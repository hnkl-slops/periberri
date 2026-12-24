//! Responses kept in memory for later requests, after RFC 9111.

use std::{
    collections::VecDeque,
    pin::Pin,
    sync::Mutex,
    task::{Context, Poll, ready},
    time::SystemTime,
};

use futures_util::{Stream, stream};
use http_cache_semantics::{BeforeRequest, CacheOptions, CachePolicy};
use hyper::{
    HeaderMap, Method, Request as HttpRequest, StatusCode, Uri,
    body::Bytes,
    header::{
        AGE, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_LOCATION, CONTENT_RANGE, ETAG, HeaderName, HeaderValue,
        IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED, LOCATION, TRANSFER_ENCODING,
    },
};
use url::Url;

use super::{
    lock,
    network::{BodyStream, Received},
    origin::is_same_origin,
};

const MAX_ENTRY_SIZE: usize = 4 * 1024 * 1024;
const MAX_TOTAL_SIZE: usize = 16 * 1024 * 1024;

const PRIVATE_CACHE: CacheOptions = CacheOptions {
    shared: false,
    cache_heuristic: 0.1,
    immutable_min_time_to_live: std::time::Duration::from_secs(24 * 3600),
    ignore_cargo_cult: false,
};

/// Headers that describe the body of a `304`, or the connection, and not the stored response.
const NOT_UPDATED: [HeaderName; 4] = [CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, TRANSFER_ENCODING];

#[derive(Clone)]
pub struct StoredResponse {
    url: Url,
    /// Whether the request had cookies, whose answers must not show up without them.
    with_credentials: bool,
    policy: CachePolicy,
    status: StatusCode,
    reason: String,
    headers: HeaderMap,
    body: Bytes,
}

/// From the one used longest ago to the one used last.
static RESPONSES: Mutex<VecDeque<StoredResponse>> = Mutex::new(VecDeque::new());

fn cache_key(url: &Url) -> Url {
    let mut key = url.clone();
    key.set_fragment(None);
    key
}

fn request_parts(method: &Method, url: &Url, headers: &HeaderMap) -> HttpRequest<()> {
    let mut request = HttpRequest::new(());
    *request.method_mut() = method.clone();
    *request.uri_mut() = url.as_str().parse::<Uri>().unwrap_or_default();
    *request.headers_mut() = headers.clone();
    request
}

fn response_parts(status: StatusCode, headers: &HeaderMap) -> hyper::Response<()> {
    let mut response = hyper::Response::new(());
    *response.status_mut() = status;
    *response.headers_mut() = headers.clone();
    response
}

pub enum Lookup {
    Missing,
    Fresh(StoredResponse),
    /// The server has to say whether it still holds.
    Stale(StoredResponse),
}

pub fn find(method: &Method, url: &Url, headers: &HeaderMap, with_credentials: bool) -> Lookup {
    if method != Method::GET {
        return Lookup::Missing;
    }
    let key = cache_key(url);
    let mut responses = lock(&RESPONSES);
    let Some(index) = responses.iter().position(|entry| entry.url == key && entry.with_credentials == with_credentials)
    else {
        return Lookup::Missing;
    };
    let entry = responses.remove(index).expect("the position is from the same list");
    responses.push_back(entry.clone());
    match entry.policy.before_request(&request_parts(method, &key, headers), SystemTime::now()) {
        BeforeRequest::Fresh(_) => Lookup::Fresh(entry),
        BeforeRequest::Stale { matches: true, .. } => Lookup::Stale(entry),
        BeforeRequest::Stale { matches: false, .. } => Lookup::Missing,
    }
}

impl StoredResponse {
    /// Makes `headers` ask whether this response still holds.
    pub fn add_validators(&self, headers: &mut HeaderMap) {
        for (validator, condition) in [(ETAG, IF_NONE_MATCH), (LAST_MODIFIED, IF_MODIFIED_SINCE)] {
            if let Some(value) = self.headers.get(validator) {
                headers.insert(condition, value.clone());
            }
        }
    }

    /// Takes over the headers of the `304` that says it still holds.
    pub fn refresh(mut self, request_headers: &HeaderMap, headers: &HeaderMap) -> Self {
        for name in headers.keys().filter(|name| !NOT_UPDATED.contains(name)) {
            self.headers.remove(name);
            for value in headers.get_all(name) {
                self.headers.append(name, value.clone());
            }
        }
        self.policy = CachePolicy::new_options(
            &request_parts(&Method::GET, &self.url, request_headers),
            &response_parts(self.status, &self.headers),
            SystemTime::now(),
            PRIVATE_CACHE,
        );
        store(self.clone());
        self
    }

    pub fn into_received(self) -> Received {
        let mut headers = self.headers;
        headers.insert(AGE, HeaderValue::from(self.policy.age(SystemTime::now()).as_secs()));
        let body = self.body;
        Received {
            status: self.status,
            reason: self.reason,
            headers,
            body: Box::pin(stream::iter([Ok(body)])),
        }
    }
}

fn remove(key: &Url) {
    lock(&RESPONSES).retain(|entry| entry.url != *key);
}

fn store(entry: StoredResponse) {
    let mut responses = lock(&RESPONSES);
    responses.retain(|other| other.url != entry.url || other.with_credentials != entry.with_credentials);
    responses.push_back(entry);
    let mut total: usize = responses.iter().map(|entry| entry.body.len()).sum();
    while total > MAX_TOTAL_SIZE
        && let Some(oldest) = responses.pop_front()
    {
        total -= oldest.body.len();
    }
}

/// Forgets what a request that changes something has made outdated.
pub fn invalidate(url: &Url, headers: &HeaderMap) {
    remove(&cache_key(url));
    for name in [LOCATION, CONTENT_LOCATION] {
        if let Some(other) = headers.get(name).and_then(|value| url.join(value.to_str().ok()?).ok())
            && is_same_origin(url, &other)
        {
            remove(&cache_key(&other));
        }
    }
}

/// Makes `received` go into the cache once its body has been read to the end, if it may.
pub fn store_when_read(url: &Url, request_headers: &HeaderMap, with_credentials: bool, received: Received) -> Received {
    let key = cache_key(url);
    let policy = CachePolicy::new_options(
        &request_parts(&Method::GET, &key, request_headers),
        &response_parts(received.status, &received.headers),
        SystemTime::now(),
        PRIVATE_CACHE,
    );
    if received.status == StatusCode::PARTIAL_CONTENT || !policy.is_storable() {
        return received;
    }
    let entry = StoredResponse {
        url: key,
        with_credentials,
        policy,
        status: received.status,
        reason: received.reason.clone(),
        headers: received.headers.clone(),
        body: Bytes::new(),
    };
    let body = Box::pin(RecordedBody { body: received.body, bytes: Vec::new(), entry: Some(entry) });
    Received { body, ..received }
}

/// Keeps a copy of a body that passes through.
struct RecordedBody {
    body: BodyStream,
    bytes: Vec<u8>,
    /// Gone once the body turned out to be too big or incomplete.
    entry: Option<StoredResponse>,
}

impl Stream for RecordedBody {
    type Item = std::io::Result<Bytes>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let next = ready!(self.body.as_mut().poll_next(context));
        match &next {
            Some(Ok(chunk)) if self.bytes.len() + chunk.len() <= MAX_ENTRY_SIZE => {
                if self.entry.is_some() {
                    self.bytes.extend_from_slice(chunk);
                }
            }
            Some(_) => {
                self.entry = None;
                self.bytes = Vec::new();
            }
            None => {
                if let Some(entry) = self.entry.take() {
                    store(StoredResponse { body: std::mem::take(&mut self.bytes).into(), ..entry });
                }
            }
        }
        Poll::Ready(next)
    }
}

//! "Fetching" of the Fetch Standard, from the main fetch down to the network.
//!
//! A game has no page and so no origin. The origin of a request is that of its first URL, as if a page of that server
//! had sent it.

use data_url::DataUrl;
use futures_util::{TryStreamExt, stream};
use hyper::{
    HeaderMap, Method, StatusCode,
    body::Bytes,
    header::{
        ACCEPT, ACCEPT_ENCODING, AUTHORIZATION, CACHE_CONTROL, CONTENT_ENCODING, CONTENT_LANGUAGE, CONTENT_LENGTH,
        CONTENT_LOCATION, CONTENT_TYPE, COOKIE, HeaderName, HeaderValue, IF_MATCH, IF_MODIFIED_SINCE, IF_NONE_MATCH,
        IF_RANGE, IF_UNMODIFIED_SINCE, LOCATION, PRAGMA, RANGE, REFERER, USER_AGENT,
    },
};
use url::Url;

use super::{
    cache::{self, Lookup},
    cookies,
    integrity::matches_metadata,
    network::{self, BodyStream, Received},
    origin::{has_bad_port, is_same_origin, is_trustworthy, remember_secure_host, upgrade_to_https},
    referrer::{ReferrerPolicy, choose_referrer},
    request::{CacheMode, Credentials, Mode, Redirect, Request, RequestBody},
};

const MAX_REDIRECTS: u32 = 20;

/// Headers that describe a request body, and go away with it.
const BODY_HEADERS: [HeaderName; 4] = [CONTENT_ENCODING, CONTENT_LANGUAGE, CONTENT_LOCATION, CONTENT_TYPE];

pub struct Response {
    /// The `type` of the `Response`.
    pub kind: &'static str,
    pub status: u16,
    pub reason: String,
    pub url: String,
    pub redirected: bool,
    pub headers: HeaderMap,
    pub body: Option<BodyStream>,
}

fn has_null_body(status: StatusCode) -> bool {
    matches!(status.as_u16(), 101 | 103 | 204 | 205 | 304)
}

fn body_of(bytes: impl Into<Bytes>) -> BodyStream {
    Box::pin(stream::iter([Ok(bytes.into())]))
}

/// Scheme fetch, for the schemes that need no network.
fn fetch_local(url: &Url) -> Result<Received, String> {
    let (content_type, body) = match url.scheme() {
        "about" if url.path() == "blank" => ("text/html;charset=utf-8".to_owned(), Vec::new()),
        "data" => {
            let data = DataUrl::process(url.as_str()).map_err(|_| "the data: URL has no comma")?;
            let (body, _) = data.decode_to_vec().map_err(|_| "the data: URL is not valid base64")?;
            (data.mime_type().to_string(), body)
        }
        scheme => return Err(format!("{scheme}: URLs cannot be fetched")),
    };
    let content_type = HeaderValue::from_str(&content_type).map_err(|error| error.to_string())?;
    Ok(Received {
        status: StatusCode::OK,
        reason: "OK".to_owned(),
        headers: HeaderMap::from_iter([(CONTENT_TYPE, content_type)]),
        body: body_of(body),
    })
}

/// The headers that go out, with those that the game does not set itself.
fn network_headers(request: &Request, cache: CacheMode, include_credentials: bool) -> HeaderMap {
    let mut headers = request.headers.clone();
    headers.entry(ACCEPT).or_insert(HeaderValue::from_static("*/*"));
    headers.entry(USER_AGENT).or_insert(HeaderValue::from_static(concat!("PeriBerri/", env!("CARGO_PKG_VERSION"))));
    if matches!(request.body, RequestBody::None) && matches!(request.method, Method::POST | Method::PUT) {
        headers.insert(CONTENT_LENGTH, HeaderValue::from_static("0"));
    }
    if let Some(referrer) = &request.referrer
        && let Some(referrer) = choose_referrer(referrer, request.referrer_policy, &request.url)
        && let Ok(referrer) = HeaderValue::from_str(&referrer)
    {
        headers.insert(REFERER, referrer);
    }
    match cache {
        CacheMode::NoCache => {
            headers.entry(CACHE_CONTROL).or_insert(HeaderValue::from_static("max-age=0"));
        }
        CacheMode::NoStore | CacheMode::Reload => {
            headers.entry(PRAGMA).or_insert(HeaderValue::from_static("no-cache"));
            headers.entry(CACHE_CONTROL).or_insert(HeaderValue::from_static("no-cache"));
        }
        _ => {}
    }
    // Part of an encoded body cannot be decoded.
    let encodings = if headers.contains_key(RANGE) { "identity" } else { "gzip, deflate, br" };
    headers.insert(ACCEPT_ENCODING, HeaderValue::from_static(encodings));
    if include_credentials && let Some(cookie) = cookies::cookie_header(&request.url) {
        headers.insert(COOKIE, cookie);
    }
    headers
}

/// HTTP-network fetch, and what follows from its answer.
async fn fetch_from_network(
    request: &mut Request,
    headers: &HeaderMap,
    include_credentials: bool,
) -> Result<Received, String> {
    let mut received = network::send(&request.method, &request.url, headers, &mut request.body, false).await?;
    // The server that answered is not the one for this address. Another connection may reach the right one.
    if received.status == StatusCode::MISDIRECTED_REQUEST && !request.is_streamed() {
        received = network::send(&request.method, &request.url, headers, &mut request.body, true).await?;
    }
    if received.status == StatusCode::PROXY_AUTHENTICATION_REQUIRED {
        return Err("a proxy asks for a password".to_owned());
    }
    if include_credentials {
        cookies::store_cookies(&request.url, &received.headers);
    }
    remember_secure_host(&request.url, &received.headers);
    Ok(received)
}

/// HTTP-network-or-cache fetch.
async fn fetch_from_cache_or_network(request: &mut Request, include_credentials: bool) -> Result<Received, String> {
    // The game checks for changes itself then, and has to see the answer.
    let is_conditional = [IF_MODIFIED_SINCE, IF_NONE_MATCH, IF_UNMODIFIED_SINCE, IF_MATCH, IF_RANGE]
        .iter()
        .any(|name| request.headers.contains_key(name));
    let cache = match request.cache {
        CacheMode::Default if is_conditional => CacheMode::NoStore,
        cache => cache,
    };
    let mut headers = network_headers(request, cache, include_credentials);
    let is_range = headers.contains_key(RANGE);

    let lookup = match cache {
        CacheMode::NoStore | CacheMode::Reload => Lookup::Missing,
        _ if is_range => Lookup::Missing,
        _ => cache::find(&request.method, &request.url, &headers, include_credentials),
    };
    let stale = match (lookup, cache) {
        (Lookup::Fresh(stored), _) | (Lookup::Stale(stored), CacheMode::ForceCache | CacheMode::OnlyIfCached) => {
            return Ok(stored.into_received());
        }
        (_, CacheMode::OnlyIfCached) => return Err("the response is not in the cache".to_owned()),
        (Lookup::Stale(stored), _) => {
            stored.add_validators(&mut headers);
            Some(stored)
        }
        (Lookup::Missing, _) => None,
    };

    let received = fetch_from_network(request, &headers, include_credentials).await?;
    if !request.method.is_safe() && (200..400).contains(&received.status.as_u16()) {
        cache::invalidate(&request.url, &received.headers);
    }
    Ok(match stale {
        Some(stored) if received.status == StatusCode::NOT_MODIFIED => {
            stored.refresh(&headers, &received.headers).into_received()
        }
        _ if request.method == Method::GET && cache != CacheMode::NoStore && !is_range => {
            cache::store_when_read(&request.url, &headers, include_credentials, received)
        }
        _ => received,
    })
}

/// Where a redirect leads, or `None` when it does not say.
fn redirect_target(url: &Url, headers: &HeaderMap) -> Result<Option<Url>, String> {
    let mut locations = headers.get_all(LOCATION).iter();
    let Some(location) = locations.next() else { return Ok(None) };
    if locations.any(|other| other != location) {
        return Err("the redirect names more than one address".to_owned());
    }
    let location = String::from_utf8_lossy(location.as_bytes());
    let mut target = url.join(&location).map_err(|error| format!("the redirect leads to {location}: {error}"))?;
    if !matches!(target.scheme(), "http" | "https") {
        return Err(format!("the redirect leads to {location}, which is not a web address"));
    }
    if target.fragment().is_none() {
        target.set_fragment(url.fragment());
    }
    Ok(Some(target))
}

/// Changes `request` as HTTP-redirect fetch does, so that it goes to `target` next.
fn follow_redirect(request: &mut Request, target: Url, received: &Received, is_cross_origin: bool) -> Result<(), String> {
    let has_password = !target.username().is_empty() || target.password().is_some();
    if request.mode == Mode::Cors && has_password && is_cross_origin {
        return Err("the redirect to another server has a password in its address".to_owned());
    }
    let status = received.status;
    if status != StatusCode::SEE_OTHER && request.is_streamed() {
        return Err("the redirect asks for the body again, which was a stream".to_owned());
    }
    let turns_into_get = match status {
        StatusCode::MOVED_PERMANENTLY | StatusCode::FOUND => request.method == Method::POST,
        StatusCode::SEE_OTHER => !matches!(request.method, Method::GET | Method::HEAD),
        _ => false,
    };
    if turns_into_get {
        request.method = Method::GET;
        request.body = RequestBody::None;
        for name in BODY_HEADERS {
            request.headers.remove(name);
        }
    }
    if !is_same_origin(&request.url, &target) {
        request.headers.remove(AUTHORIZATION);
    }
    if let Some(policy) = ReferrerPolicy::from_headers(&received.headers) {
        request.referrer_policy = policy;
    }
    request.url = target;
    Ok(())
}

/// Reads the whole body and compares it with the integrity metadata.
async fn verify(body: Option<BodyStream>, metadata: &str) -> Result<BodyStream, String> {
    let body = body.ok_or("a response without a body has no integrity")?;
    let bytes = body
        .try_fold(Vec::new(), |mut bytes, chunk| async move {
            bytes.extend_from_slice(&chunk);
            Ok(bytes)
        })
        .await
        .map_err(|error| network::describe(&error))?;
    if matches_metadata(&bytes, metadata) {
        Ok(body_of(bytes))
    } else {
        Err("the body does not match the integrity metadata".to_owned())
    }
}

/// Main fetch. The error is the reason of a network error.
pub async fn fetch(mut request: Request) -> Result<Response, String> {
    upgrade_to_https(&mut request.url);
    let origin = request.url.clone();
    let is_local = !matches!(origin.scheme(), "http" | "https");
    let mut left_origin = false;
    let mut redirects = 0;
    let mut kind = "basic";
    let received = loop {
        if is_local {
            break fetch_local(&request.url)?;
        }
        upgrade_to_https(&mut request.url);
        left_origin |= !is_same_origin(&origin, &request.url);
        if has_bad_port(&request.url) {
            return Err(format!("the port of {} belongs to another protocol", request.url));
        }
        if origin.scheme() == "https" && !is_trustworthy(&request.url) {
            return Err(format!("the redirect leads from HTTPS to {}, which is not encrypted", request.url));
        }
        if left_origin && request.mode == Mode::SameOrigin {
            return Err(format!("the redirect leads to another server, {}", request.url));
        }
        let include_credentials = match request.credentials {
            Credentials::Omit => false,
            Credentials::SameOrigin => !left_origin,
            Credentials::Include => true,
        };
        let received = fetch_from_cache_or_network(&mut request, include_credentials).await?;
        if !matches!(received.status.as_u16(), 301 | 302 | 303 | 307 | 308) {
            break received;
        }
        match request.redirect {
            Redirect::Error => return Err(format!("{} redirects", request.url)),
            Redirect::Manual => {
                kind = "opaqueredirect";
                break received;
            }
            Redirect::Follow => {}
        }
        let Some(target) = redirect_target(&request.url, &received.headers)? else { break received };
        if redirects == MAX_REDIRECTS {
            return Err("there are too many redirects".to_owned());
        }
        redirects += 1;
        let is_cross_origin = left_origin || !is_same_origin(&origin, &target);
        follow_redirect(&mut request, target, &received, is_cross_origin)?;
    };

    let mut url = request.url;
    url.set_fragment(None);
    if kind == "opaqueredirect" {
        return Ok(Response {
            kind,
            status: 0,
            reason: String::new(),
            url: url.into(),
            redirected: false,
            headers: HeaderMap::new(),
            body: None,
        });
    }
    let has_body = request.method != Method::HEAD && !has_null_body(received.status);
    let mut body = has_body.then_some(received.body);
    if !request.integrity.is_empty() {
        body = Some(verify(body, &request.integrity).await?);
    }
    Ok(Response {
        kind,
        status: received.status.as_u16(),
        reason: received.reason,
        url: url.into(),
        redirected: redirects > 0,
        headers: received.headers,
        body,
    })
}

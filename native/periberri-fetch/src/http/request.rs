//! The request that a game hands over.

use std::{
    convert::Infallible,
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    task::{Context, Poll, ready},
};

use hyper::{
    HeaderMap, Method,
    body::{Body, Bytes, Frame},
    header::{HeaderName, HeaderValue},
};
use tokio::sync::mpsc::UnboundedReceiver;
use url::Url;

use super::referrer::ReferrerPolicy;

#[derive(Clone, Copy, PartialEq)]
pub enum Mode {
    Cors,
    NoCors,
    SameOrigin,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Credentials {
    Omit,
    SameOrigin,
    Include,
}

#[derive(Clone, Copy, PartialEq)]
pub enum CacheMode {
    Default,
    NoStore,
    Reload,
    NoCache,
    ForceCache,
    OnlyIfCached,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Redirect {
    Follow,
    Error,
    Manual,
}

pub enum RequestBody {
    None,
    Bytes(Bytes),
    /// Can be sent once only. It is gone after that.
    Stream(Option<Upload>),
}

/// The part of a streamed body that the game has written so far.
pub struct Upload {
    receiver: UnboundedReceiver<Bytes>,
    waiting: Arc<AtomicUsize>,
}

impl Upload {
    pub fn new(receiver: UnboundedReceiver<Bytes>, waiting: Arc<AtomicUsize>) -> Self {
        Self { receiver, waiting }
    }
}

impl Body for Upload {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        let chunk = ready!(self.receiver.poll_recv(context));
        Poll::Ready(chunk.map(|chunk| {
            self.waiting.fetch_sub(chunk.len(), Ordering::Relaxed);
            Ok(Frame::data(chunk))
        }))
    }
}

pub struct Request {
    pub method: Method,
    pub url: Url,
    pub headers: HeaderMap,
    pub body: RequestBody,
    pub mode: Mode,
    pub credentials: Credentials,
    pub cache: CacheMode,
    pub redirect: Redirect,
    pub referrer: Option<Url>,
    pub referrer_policy: ReferrerPolicy,
    pub integrity: String,
}

impl Request {
    /// Reads one line each for the method, the URL, the options, the referrer and the integrity metadata, and then
    /// `name: value` for each header. The options are the mode, the credentials, the cache mode, the redirect mode, the
    /// referrer policy or `-`, and `none`, `bytes` or `stream` for the body, with spaces between them.
    pub fn parse(head: &str, body: &[u8], upload: Upload) -> Option<Self> {
        let mut lines = head.split('\n');
        let method = Method::from_bytes(lines.next()?.as_bytes()).ok()?;
        let url = Url::parse(lines.next()?).ok()?;
        let mut options = lines.next()?.split(' ');
        let mode = match options.next()? {
            "cors" => Mode::Cors,
            "no-cors" => Mode::NoCors,
            "same-origin" => Mode::SameOrigin,
            _ => return None,
        };
        let credentials = match options.next()? {
            "omit" => Credentials::Omit,
            "same-origin" => Credentials::SameOrigin,
            "include" => Credentials::Include,
            _ => return None,
        };
        let cache = match options.next()? {
            "default" => CacheMode::Default,
            "no-store" => CacheMode::NoStore,
            "reload" => CacheMode::Reload,
            "no-cache" => CacheMode::NoCache,
            "force-cache" => CacheMode::ForceCache,
            "only-if-cached" => CacheMode::OnlyIfCached,
            _ => return None,
        };
        let redirect = match options.next()? {
            "follow" => Redirect::Follow,
            "error" => Redirect::Error,
            "manual" => Redirect::Manual,
            _ => return None,
        };
        let referrer_policy = ReferrerPolicy::parse(options.next()?).unwrap_or_default();
        let body = match options.next()? {
            "none" => RequestBody::None,
            "bytes" => RequestBody::Bytes(Bytes::copy_from_slice(body)),
            "stream" => RequestBody::Stream(Some(upload)),
            _ => return None,
        };
        let referrer = Url::parse(lines.next()?).ok();
        let integrity = lines.next()?.to_owned();
        let mut headers = HeaderMap::new();
        for line in lines {
            let (name, value) = line.split_once(": ")?;
            // Each character stands for the byte with its number, as in the values of `Headers`.
            let value: Vec<u8> = value.chars().map(|char| u8::try_from(char).ok()).collect::<Option<_>>()?;
            headers.append(HeaderName::from_bytes(name.as_bytes()).ok()?, HeaderValue::from_bytes(&value).ok()?);
        }
        Some(Self {
            method,
            url,
            headers,
            body,
            mode,
            credentials,
            cache,
            redirect,
            referrer,
            referrer_policy,
            integrity,
        })
    }

    pub fn is_streamed(&self) -> bool {
        matches!(self.body, RequestBody::Stream(_))
    }
}

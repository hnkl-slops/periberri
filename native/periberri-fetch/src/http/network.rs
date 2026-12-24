//! One request over a connection, without redirects.

use std::{error::Error, io, pin::Pin, sync::OnceLock};

use async_compression::tokio::bufread::{BrotliDecoder, GzipDecoder, ZlibDecoder};
use futures_util::{Stream, TryStreamExt};
use http_body_util::{BodyExt, Empty, Full, combinators::UnsyncBoxBody};
use hyper::{
    HeaderMap, Method, Request as HttpRequest, StatusCode, Uri, Version,
    body::Bytes,
    ext::ReasonPhrase,
    header::{CONTENT_ENCODING, CONTENT_LENGTH},
};
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder};
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::{TokioExecutor, TokioTimer},
};
use rustls::crypto::aws_lc_rs;
use tokio::io::AsyncRead;
use tokio_util::io::{ReaderStream, StreamReader};
use url::Url;

use super::request::RequestBody;

pub type BodyStream = Pin<Box<dyn Stream<Item = io::Result<Bytes>> + Send>>;

pub struct Received {
    pub status: StatusCode,
    pub reason: String,
    pub headers: HeaderMap,
    pub body: BodyStream,
}

type SentBody = UnsyncBoxBody<Bytes, std::convert::Infallible>;
type HttpClient = Client<HttpsConnector<HttpConnector>, SentBody>;

fn new_client() -> HttpClient {
    let mut http = HttpConnector::new();
    http.enforce_http(false);
    // Game messages are small, and must not wait for more to fill a packet.
    http.set_nodelay(true);
    let https = HttpsConnectorBuilder::new()
        .with_provider_and_webpki_roots(aws_lc_rs::default_provider())
        .expect("aws-lc-rs supports the default versions of TLS")
        .https_or_http()
        .enable_http1()
        .enable_http2()
        .wrap_connector(http);
    Client::builder(TokioExecutor::new()).pool_timer(TokioTimer::new()).build(https)
}

/// Shared by all requests, so that they reuse connections.
fn client() -> &'static HttpClient {
    static CLIENT: OnceLock<HttpClient> = OnceLock::new();
    CLIENT.get_or_init(new_client)
}

/// The message of an error and of what caused it.
pub fn describe(error: &dyn Error) -> String {
    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let cause_message = cause.to_string();
        if !message.contains(&cause_message) {
            message = format!("{message}: {cause_message}");
        }
        source = cause.source();
    }
    message.replace('\n', " ")
}

fn into_sent_body(body: &mut RequestBody) -> Result<SentBody, String> {
    Ok(match body {
        RequestBody::None => Empty::new().boxed_unsync(),
        RequestBody::Bytes(bytes) => Full::new(bytes.clone()).boxed_unsync(),
        RequestBody::Stream(upload) => upload.take().ok_or("a streamed body cannot be sent again")?.boxed_unsync(),
    })
}

/// Undoes the encodings that `Content-Encoding` lists. A body in an unknown one stays as it is.
fn decode(headers: &HeaderMap, body: BodyStream) -> BodyStream {
    let codings: Vec<String> = headers
        .get_all(CONTENT_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(|coding| coding.trim().to_ascii_lowercase())
        .filter(|coding| !coding.is_empty() && coding != "identity")
        .collect();
    let is_known = |coding: &String| matches!(coding.as_str(), "gzip" | "x-gzip" | "deflate" | "br");
    let is_empty = headers.get(CONTENT_LENGTH).is_some_and(|length| length == "0");
    if codings.is_empty() || is_empty || !codings.iter().all(is_known) {
        return body;
    }
    codings.iter().rev().fold(body, |body, coding| {
        let encoded = StreamReader::new(body);
        let decoded: Pin<Box<dyn AsyncRead + Send>> = match coding.as_str() {
            "br" => Box::pin(BrotliDecoder::new(encoded)),
            "deflate" => Box::pin(ZlibDecoder::new(encoded)),
            _ => {
                let mut decoder = GzipDecoder::new(encoded);
                decoder.multiple_members(true);
                Box::pin(decoder)
            }
        };
        Box::pin(ReaderStream::with_capacity(decoded, 16 * 1024))
    })
}

/// Sends a request. `is_retry` keeps it off the connections that other requests use.
pub async fn send(
    method: &Method,
    url: &Url,
    headers: &HeaderMap,
    body: &mut RequestBody,
    is_retry: bool,
) -> Result<Received, String> {
    let mut target = url.clone();
    target.set_fragment(None);
    // These only fail for addresses without a host, and a web address has one.
    let _ = target.set_username("");
    let _ = target.set_password(None);
    let mut request = HttpRequest::new(into_sent_body(body)?);
    *request.method_mut() = method.clone();
    *request.uri_mut() = target.as_str().parse::<Uri>().map_err(|error| format!("{target}: {error}"))?;
    *request.headers_mut() = headers.clone();
    let sent = if is_retry { new_client().request(request) } else { client().request(request) };
    let response = sent.await.map_err(|error| describe(&error))?;

    let (parts, body) = response.into_parts();
    let reason = match parts.extensions.get::<ReasonPhrase>() {
        Some(reason) => reason.as_bytes().iter().map(|&byte| char::from(byte)).collect(),
        // HTTP/2 has no reason phrases.
        None if parts.version == Version::HTTP_2 => String::new(),
        None => parts.status.canonical_reason().unwrap_or_default().to_owned(),
    };
    let body = decode(&parts.headers, Box::pin(body.into_data_stream().map_err(io::Error::other)));
    Ok(Received { status: parts.status, reason, headers: parts.headers, body })
}

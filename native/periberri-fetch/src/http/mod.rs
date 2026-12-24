//! HTTP requests of native games, after the algorithms of the Fetch Standard. The README says where they differ.
//!
//! One thread runs all requests. The game asks for what arrived, because Rust cannot call back into it.

use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    sync::{
        Arc, Mutex, MutexGuard, OnceLock, PoisonError,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
};

use futures_util::StreamExt;
use hyper::body::Bytes;
use tokio::{
    runtime::{Builder, Handle},
    sync::{
        Notify,
        mpsc::{UnboundedSender, unbounded_channel},
    },
    task::AbortHandle,
};

use crate::{bytes, write_out};
use fetch::Response;
use request::{Request, Upload};

mod cache;
mod cookies;
mod fetch;
mod integrity;
mod network;
mod origin;
mod referrer;
mod request;

/// How much of a response waits for the game before the connection is told to pause.
const BUFFER_LIMIT: usize = 1024 * 1024;

// What `periberri_http_read` returns instead of a length.
const BODY_ENDED: u32 = 0x7fff_ffff;
const BODY_FAILED: u32 = 0x7fff_fffe;

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct Progress {
    /// What `periberri_http_head` writes. Empty until the response starts.
    head: Vec<u8>,
    chunks: VecDeque<Bytes>,
    buffered: usize,
    ended: bool,
    failure: Option<String>,
}

#[derive(Default)]
struct Shared {
    progress: Mutex<Progress>,
    /// Signaled when the game has read from a full buffer.
    room: Notify,
}

struct Exchange {
    shared: Arc<Shared>,
    task: AbortHandle,
    upload: Option<UnboundedSender<Bytes>>,
    /// Bytes given to `periberri_http_write` that the connection has not taken yet.
    waiting: Arc<AtomicUsize>,
}

#[derive(Default)]
struct Exchanges {
    last_handle: u32,
    running: HashMap<u32, Exchange>,
}

thread_local! {
    static EXCHANGES: RefCell<Exchanges> = RefCell::default();
}

fn runtime() -> &'static Handle {
    static RUNTIME: OnceLock<Handle> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        let runtime = Builder::new_current_thread().enable_all().build().expect("the system has no event queue left");
        let handle = runtime.handle().clone();
        thread::spawn(move || runtime.block_on(std::future::pending::<()>()));
        handle
    })
}

/// The kind, the status, the reason phrase, the URL, 1 after a redirect, 1 with a body, and then `name: value` for each
/// header, one per line.
fn encode_head(response: &Response) -> Vec<u8> {
    let mut head = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        response.kind,
        response.status,
        response.reason,
        response.url,
        u8::from(response.redirected),
        u8::from(response.body.is_some()),
    );
    for (name, value) in &response.headers {
        head.push_str(&format!("\n{name}: "));
        // Each byte becomes the character with its number, as the values of `Headers` do.
        head.extend(value.as_bytes().iter().map(|&byte| char::from(byte)));
    }
    head.into_bytes()
}

async fn run(request: Request, shared: &Shared) -> Result<(), String> {
    let response = fetch::fetch(request).await?;
    lock(&shared.progress).head = encode_head(&response);
    let Some(mut body) = response.body else { return Ok(()) };
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|error| network::describe(&error))?;
        loop {
            let room = shared.room.notified();
            if lock(&shared.progress).buffered < BUFFER_LIMIT {
                break;
            }
            room.await;
        }
        let mut progress = lock(&shared.progress);
        progress.buffered += chunk.len();
        progress.chunks.push_back(chunk);
    }
    Ok(())
}

/// Sends a request and returns a handle, or 0 when it is not a valid one. `Request::parse` describes `head`. A request
/// with a streamed body takes it from `periberri_http_write`, and ignores `body`.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_http_send(head: *const u8, head_len: usize, body: *const u8, body_len: usize) -> u32 {
    let (sender, receiver) = unbounded_channel();
    let waiting = Arc::<AtomicUsize>::default();
    let upload = Upload::new(receiver, Arc::clone(&waiting));
    let Some(request) = Request::parse(&String::from_utf8_lossy(bytes(head, head_len)), bytes(body, body_len), upload)
    else {
        return 0;
    };
    let upload = request.is_streamed().then_some(sender);
    let shared = Arc::<Shared>::default();
    let progress = Arc::clone(&shared);
    let task = runtime().spawn(async move {
        let failure = run(request, &progress).await.err();
        let mut progress = lock(&progress.progress);
        if let Some(reason) = &failure
            && progress.head.is_empty()
        {
            progress.head = format!("error\n{reason}").into_bytes();
        }
        progress.failure = failure;
        progress.ended = true;
    });
    EXCHANGES.with_borrow_mut(|exchanges| {
        exchanges.last_handle += 1;
        let exchange = Exchange { shared, task: task.abort_handle(), upload, waiting };
        exchanges.running.insert(exchanges.last_handle, exchange);
        exchanges.last_handle
    })
}

/// Adds `data` to a streamed request body, and returns how many bytes the connection has not taken yet. Empty `data`
/// only asks for that.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_http_write(handle: u32, data: *const u8, data_len: usize) -> u32 {
    EXCHANGES.with_borrow(|exchanges| {
        let Some(exchange) = exchanges.running.get(&handle) else { return 0 };
        let Some(upload) = &exchange.upload else { return 0 };
        if data_len > 0 {
            exchange.waiting.fetch_add(data_len, Ordering::Relaxed);
            // The server may answer without reading the whole body. The rest is dropped then.
            if upload.send(Bytes::copy_from_slice(bytes(data, data_len))).is_err() {
                exchange.waiting.store(0, Ordering::Relaxed);
            }
        }
        if upload.is_closed() { 0 } else { exchange.waiting.load(Ordering::Relaxed) as u32 }
    })
}

/// Ends a streamed request body.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_http_end_body(handle: u32) {
    EXCHANGES.with_borrow_mut(|exchanges| {
        if let Some(exchange) = exchanges.running.get_mut(&handle) {
            exchange.upload = None;
        }
    });
}

/// Writes what `encode_head` describes and returns its length, or `error` and the reason when there is no response. It
/// returns 0 while the request runs, and the required length when `out` is too small.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_http_head(handle: u32, out: *mut u8, out_len: usize) -> u32 {
    EXCHANGES.with_borrow(|exchanges| {
        exchanges.running.get(&handle).map_or(0, |exchange| write_out(out, out_len, &lock(&exchange.shared.progress).head))
    })
}

/// Moves as much of the response body as fits to `out` and returns its length. It returns 0 when nothing has arrived,
/// `BODY_ENDED` after the last byte and `BODY_FAILED` when the rest cannot come.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_http_read(handle: u32, out: *mut u8, out_len: usize) -> u32 {
    EXCHANGES.with_borrow(|exchanges| {
        let Some(exchange) = exchanges.running.get(&handle) else { return BODY_FAILED };
        let mut progress = lock(&exchange.shared.progress);
        let mut length = 0;
        while length < out_len
            && let Some(chunk) = progress.chunks.front_mut()
        {
            let part = chunk.split_to(chunk.len().min(out_len - length));
            // SAFETY: `length` is less than `out_len`, so the pointer stays inside the span that Perry passes.
            write_out(unsafe { out.add(length) }, out_len - length, &part);
            length += part.len();
            if chunk.is_empty() {
                progress.chunks.pop_front();
            }
        }
        if length > 0 {
            progress.buffered -= length;
            exchange.shared.room.notify_waiters();
            return length as u32;
        }
        match (&progress.failure, progress.ended) {
            (Some(_), _) => BODY_FAILED,
            (None, true) => BODY_ENDED,
            (None, false) => 0,
        }
    })
}

/// Writes why the request or its response ended early, and returns the length of that.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_http_failure(handle: u32, out: *mut u8, out_len: usize) -> u32 {
    EXCHANGES.with_borrow(|exchanges| {
        let Some(exchange) = exchanges.running.get(&handle) else { return 0 };
        lock(&exchange.shared.progress).failure.as_ref().map_or(0, |reason| write_out(out, out_len, reason.as_bytes()))
    })
}

/// Ends the handle. A request that still runs is aborted, which closes its connection.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_http_close(handle: u32) {
    if let Some(exchange) = EXCHANGES.with_borrow_mut(|exchanges| exchanges.running.remove(&handle)) {
        exchange.task.abort();
    }
}

#[cfg(test)]
mod tests;

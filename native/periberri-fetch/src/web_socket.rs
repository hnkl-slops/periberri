//! WebSocket connections of native games.

use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    io::ErrorKind,
    net::TcpStream,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError, channel},
    },
    thread,
    time::{Duration, Instant},
};

use tungstenite::{
    ClientRequestBuilder, Error, Message, WebSocket,
    http::Uri,
    protocol::{CloseFrame, frame::coding::CloseCode},
    stream::MaybeTlsStream,
};

use crate::{bytes, write_out};

/// Close codes that browsers report when the server sent none, and when the connection ended without a close.
const NO_STATUS: u16 = 1005;
const ABNORMAL_CLOSURE: u16 = 1006;

/// How long to wait for something to send before looking for something received.
const READ_INTERVAL: Duration = Duration::from_millis(4);
/// How long the server may take to answer a close.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, PartialEq)]
enum SocketEvent {
    Open,
    Text(Vec<u8>),
    Binary(Vec<u8>),
    Close { code: u16, reason: String },
    Error(String),
}

impl SocketEvent {
    /// One byte for the kind, then the content. A close holds its code as a little-endian `u16` before the reason.
    fn encode(&self) -> Vec<u8> {
        match self {
            Self::Open => vec![1],
            Self::Text(text) => [&[2], text.as_slice()].concat(),
            Self::Binary(data) => [&[3], data.as_slice()].concat(),
            Self::Close { code, reason } => [&[4], code.to_le_bytes().as_slice(), reason.as_bytes()].concat(),
            Self::Error(message) => [&[5], message.as_bytes()].concat(),
        }
    }
}

enum Command {
    Send(Message),
    Close { code: u16, reason: String },
}

type Events = Arc<Mutex<VecDeque<SocketEvent>>>;

fn lock(events: &Events) -> MutexGuard<'_, VecDeque<SocketEvent>> {
    events.lock().unwrap_or_else(PoisonError::into_inner)
}

struct Socket {
    commands: Sender<Command>,
    events: Events,
}

#[derive(Default)]
struct Sockets {
    last_handle: u32,
    open: HashMap<u32, Socket>,
}

thread_local! {
    static SOCKETS: RefCell<Sockets> = RefCell::default();
}

type Stream = WebSocket<MaybeTlsStream<TcpStream>>;

fn connect(request: ClientRequestBuilder) -> Result<Stream, Error> {
    let (socket, _) = tungstenite::connect(request)?;
    let stream = match socket.get_ref() {
        MaybeTlsStream::Plain(stream) => stream,
        MaybeTlsStream::Rustls(stream) => stream.get_ref(),
        _ => unreachable!("rustls is the only TLS library that is built in"),
    };
    // Game messages are small, and must not wait for more to fill a packet.
    stream.set_nodelay(true)?;
    stream.set_nonblocking(true)?;
    Ok(socket)
}

fn would_block(error: &Error) -> bool {
    matches!(error, Error::Io(error) if error.kind() == ErrorKind::WouldBlock)
}

/// Passes messages both ways until the connection ends, and returns the code and the reason it ended with.
fn exchange(socket: &mut Stream, commands: &Receiver<Command>, events: &Events) -> Result<(u16, String), Error> {
    let mut closing: Option<((u16, String), Instant)> = None;
    let mut closed_by_server = None;
    loop {
        // Waits for the first command only, so that a burst goes out at once.
        let mut next = commands.recv_timeout(READ_INTERVAL).map_err(|error| match error {
            RecvTimeoutError::Timeout => TryRecvError::Empty,
            RecvTimeoutError::Disconnected => TryRecvError::Disconnected,
        });
        while let Ok(command) = next {
            let sent = match command {
                Command::Send(message) => socket.write(message),
                Command::Close { code, reason } => {
                    let frame = CloseFrame { code: CloseCode::from(code), reason: reason.clone().into() };
                    closing.get_or_insert(((code, reason), Instant::now()));
                    socket.close(Some(frame))
                }
            };
            match sent {
                Err(error) if !would_block(&error) && closing.is_none() => return Err(error),
                _ => {}
            }
            next = commands.try_recv();
        }
        if matches!(next, Err(TryRecvError::Disconnected)) {
            return Ok((ABNORMAL_CLOSURE, String::new()));
        }
        match socket.flush() {
            Err(error) if !would_block(&error) && closing.is_none() && closed_by_server.is_none() => return Err(error),
            _ => {}
        }
        loop {
            match socket.read() {
                Ok(Message::Text(text)) => lock(events).push_back(SocketEvent::Text(text.as_bytes().to_vec())),
                Ok(Message::Binary(data)) => lock(events).push_back(SocketEvent::Binary(data.to_vec())),
                Ok(Message::Close(frame)) => {
                    closed_by_server =
                        Some(frame.map_or((NO_STATUS, String::new()), |f| (f.code.into(), f.reason.to_string())));
                }
                // `tungstenite` answers pings itself.
                Ok(_) => {}
                Err(error) if would_block(&error) => break,
                Err(error) => {
                    return match closing.map(|(close, _)| close).or(closed_by_server) {
                        Some(close) => Ok(close),
                        None => Err(error),
                    };
                }
            }
        }
        if let Some((close, since)) = &closing
            && since.elapsed() > CLOSE_TIMEOUT
        {
            return Ok(close.clone());
        }
    }
}

fn run(request: ClientRequestBuilder, commands: &Receiver<Command>, events: &Events) {
    let ended = connect(request).and_then(|mut socket| {
        lock(events).push_back(SocketEvent::Open);
        exchange(&mut socket, commands, events)
    });
    let mut events = lock(events);
    let (code, reason) = ended.unwrap_or_else(|error| {
        events.push_back(SocketEvent::Error(error.to_string()));
        (ABNORMAL_CLOSURE, String::new())
    });
    events.push_back(SocketEvent::Close { code, reason });
}

/// Starts to connect and returns a handle, or 0 when `url` is not a WebSocket address. `protocols` are joined by commas.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_ws_connect(url: *const u8, url_len: usize, protocols: *const u8, protocols_len: usize) -> u32 {
    let Ok(uri) = Uri::try_from(bytes(url, url_len)) else { return 0 };
    if !matches!(uri.scheme_str(), Some("ws" | "wss")) {
        return 0;
    }
    let protocols = String::from_utf8_lossy(bytes(protocols, protocols_len));
    let request = protocols
        .split(',')
        .filter(|name| !name.is_empty())
        .fold(ClientRequestBuilder::new(uri), |request, name| request.with_sub_protocol(name));

    let (commands, received) = channel();
    let events = Events::default();
    let shared = Arc::clone(&events);
    thread::spawn(move || run(request, &received, &shared));
    SOCKETS.with_borrow_mut(|sockets| {
        sockets.last_handle += 1;
        sockets.open.insert(sockets.last_handle, Socket { commands, events });
        sockets.last_handle
    })
}

/// Writes the next event and returns its length, or 0 when there is none. When `out` is too small it returns the
/// required length and keeps the event. The handle ends with the close event.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_ws_next_event(handle: u32, out: *mut u8, out_len: usize) -> u32 {
    SOCKETS.with_borrow_mut(|sockets| {
        let Some(socket) = sockets.open.get(&handle) else { return 0 };
        let mut events = lock(&socket.events);
        let Some(event) = events.front() else { return 0 };
        let length = write_out(out, out_len, &event.encode());
        if length as usize > out_len {
            return length;
        }
        let is_last = matches!(events.pop_front(), Some(SocketEvent::Close { .. }));
        drop(events);
        if is_last {
            sockets.open.remove(&handle);
        }
        length
    })
}

fn send_command(handle: u32, command: Command) {
    SOCKETS.with_borrow(|sockets| {
        if let Some(socket) = sockets.open.get(&handle) {
            // This fails once the connection has ended, which the game reads from the events.
            let _ = socket.commands.send(command);
        }
    });
}

/// Sends a message, as text when `is_text` is not 0.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_ws_send(handle: u32, is_text: u32, data: *const u8, data_len: usize) {
    let data = bytes(data, data_len);
    let message = if is_text != 0 {
        Message::text(String::from_utf8_lossy(data).into_owned())
    } else {
        Message::binary(data.to_vec())
    };
    send_command(handle, Command::Send(message));
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_ws_close(handle: u32, code: u32, reason: *const u8, reason_len: usize) {
    let reason = String::from_utf8_lossy(bytes(reason, reason_len)).into_owned();
    send_command(handle, Command::Close { code: code as u16, reason });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn connect_to(url: &str, protocols: &str) -> u32 {
        periberri_ws_connect(url.as_ptr(), url.len(), protocols.as_ptr(), protocols.len())
    }

    fn next_event(handle: u32) -> Vec<u8> {
        let mut out = vec![0; 16];
        let started = Instant::now();
        loop {
            match periberri_ws_next_event(handle, out.as_mut_ptr(), out.len()) as usize {
                0 => {
                    assert!(started.elapsed() < Duration::from_secs(5), "no event came");
                    thread::sleep(Duration::from_millis(2));
                }
                length if length > out.len() => out.resize(length, 0),
                length => return out[..length].to_vec(),
            }
        }
    }

    fn serve(handler: impl FnOnce(WebSocket<TcpStream>) + Send + 'static) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("ws://{}/room", listener.local_addr().unwrap());
        thread::spawn(move || handler(tungstenite::accept(listener.accept().unwrap().0).unwrap()));
        url
    }

    #[test]
    fn passes_messages_both_ways_and_closes_with_the_code_of_the_game() {
        let url = serve(|mut socket| {
            loop {
                match socket.read() {
                    Ok(message) if message.is_text() || message.is_binary() => socket.send(message).unwrap(),
                    Ok(_) => {}
                    Err(_) => return,
                }
            }
        });
        let handle = connect_to(&url, "");
        assert_eq!(next_event(handle), [1]);
        let big = vec![7u8; 300_000];
        periberri_ws_send(handle, 1, "こんにちは".as_ptr(), "こんにちは".len());
        periberri_ws_send(handle, 0, big.as_ptr(), big.len());
        assert_eq!(next_event(handle), SocketEvent::Text("こんにちは".into()).encode());
        assert_eq!(next_event(handle), SocketEvent::Binary(big).encode());
        periberri_ws_close(handle, 4001, "left".as_ptr(), 4);
        assert_eq!(next_event(handle), SocketEvent::Close { code: 4001, reason: "left".into() }.encode());
        let mut out = [0; 16];
        assert_eq!(periberri_ws_next_event(handle, out.as_mut_ptr(), out.len()), 0);
    }

    #[test]
    fn reports_the_code_and_reason_of_the_server() {
        let url = serve(|mut socket| {
            socket.close(Some(CloseFrame { code: CloseCode::from(4003), reason: "room is full".into() })).unwrap();
            while socket.read().is_ok() {}
        });
        let handle = connect_to(&url, "");
        assert_eq!(next_event(handle), [1]);
        assert_eq!(next_event(handle), SocketEvent::Close { code: 4003, reason: "room is full".into() }.encode());
    }

    #[test]
    fn reports_a_server_that_cannot_be_reached_or_vanishes() {
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let refused = connect_to(&format!("ws://127.0.0.1:{port}/"), "");
        assert_eq!(next_event(refused)[0], 5);
        assert_eq!(next_event(refused), SocketEvent::Close { code: 1006, reason: String::new() }.encode());

        let vanished = connect_to(&serve(drop), "");
        assert_eq!(next_event(vanished), [1]);
        assert_eq!(next_event(vanished)[0], 5);
        assert_eq!(next_event(vanished), SocketEvent::Close { code: 1006, reason: String::new() }.encode());
        assert_eq!(connect_to("https://localhost/", ""), 0);
    }
}

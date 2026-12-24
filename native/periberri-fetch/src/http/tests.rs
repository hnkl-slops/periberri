use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    ptr,
    sync::mpsc::{Receiver, channel},
    time::{Duration, Instant},
};

use super::*;

const DEFAULTS: &str = "cors same-origin default follow - none";
const TIMEOUT: Duration = Duration::from_secs(5);

fn wait_for<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let started = Instant::now();
    loop {
        if let Some(value) = check() {
            return value;
        }
        assert!(started.elapsed() < TIMEOUT, "{what} did not happen");
        thread::sleep(Duration::from_millis(1));
    }
}

struct Answer {
    handle: u32,
    head: String,
}

impl Answer {
    fn line(&self, index: usize) -> &str {
        self.head.lines().nth(index).unwrap_or_default()
    }

    fn status(&self) -> &str {
        self.line(1)
    }

    fn headers(&self, name: &str) -> Vec<&str> {
        self.head.lines().skip(6).filter_map(|line| line.strip_prefix(name)?.strip_prefix(": ")).collect()
    }

    fn body(&self) -> Result<Vec<u8>, String> {
        let mut body = Vec::new();
        let mut out = vec![0; 100_000];
        wait_for("the end of the body", || match periberri_http_read(self.handle, out.as_mut_ptr(), out.len()) {
            BODY_ENDED => Some(Ok(())),
            BODY_FAILED => {
                let length = periberri_http_failure(self.handle, out.as_mut_ptr(), out.len()) as usize;
                Some(Err(String::from_utf8(out[..length].to_vec()).unwrap()))
            }
            length => {
                body.extend_from_slice(&out[..length as usize]);
                None
            }
        })?;
        periberri_http_close(self.handle);
        Ok(body)
    }

    fn text(&self) -> String {
        String::from_utf8(self.body().unwrap()).unwrap()
    }
}

fn send(method: &str, url: &str, options: &str, rest: &str, body: &[u8]) -> u32 {
    let head = format!("{method}\n{url}\n{options}\n{rest}");
    periberri_http_send(head.as_ptr(), head.len(), body.as_ptr(), body.len())
}

fn wait_for_head(handle: u32) -> Answer {
    assert_ne!(handle, 0);
    let mut out = vec![0; 8192];
    let length = wait_for("the response", || match periberri_http_head(handle, out.as_mut_ptr(), out.len()) {
        0 => None,
        length => Some(length as usize),
    });
    Answer { handle, head: String::from_utf8(out[..length].to_vec()).unwrap() }
}

/// `rest` is the referrer, the integrity metadata and the headers, one per line.
fn fetch_with(method: &str, url: &str, options: &str, rest: &str, body: &[u8]) -> Answer {
    wait_for_head(send(method, url, options, rest, body))
}

fn fetch(url: &str) -> Answer {
    fetch_with("GET", url, DEFAULTS, "\n", b"")
}

/// Reads a request with a body of the announced length, or a chunked one.
fn read_request(stream: &mut TcpStream) -> Option<String> {
    let mut received = Vec::new();
    loop {
        let text = String::from_utf8_lossy(&received).into_owned();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let head = head.to_lowercase();
            let length = head.lines().find_map(|line| line.strip_prefix("content-length: ")?.parse().ok()).unwrap_or(0);
            let is_complete =
                if head.contains("transfer-encoding: chunked") { body.ends_with("0\r\n\r\n") } else { body.len() >= length };
            if is_complete {
                return Some(text);
            }
        }
        let mut chunk = [0; 4096];
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(length) => received.extend_from_slice(&chunk[..length]),
        }
    }
}

struct Server {
    port: u16,
    requests: Receiver<String>,
}

impl Server {
    /// Answers each request with what `respond` makes of it, on a connection of its own.
    fn start(respond: impl Fn(&str) -> Vec<u8> + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (sender, requests) = channel();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let Some(request) = read_request(&mut stream) else { continue };
                stream.write_all(&respond(&request)).unwrap();
                if sender.send(request).is_err() {
                    return;
                }
            }
        });
        Self { port, requests }
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    /// The same server as another origin.
    fn other_url(&self, path: &str) -> String {
        format!("http://localhost:{}{path}", self.port)
    }

    fn next_request(&self) -> String {
        self.requests.recv_timeout(TIMEOUT).unwrap()
    }
}

fn response(status: &str, headers: &str, body: &[u8]) -> Vec<u8> {
    let head = format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n{headers}\r\n", body.len());
    [head.as_bytes(), body].concat()
}

fn path(request: &str) -> &str {
    request.split(' ').nth(1).unwrap()
}

#[test]
fn keeps_repeated_headers_the_reason_and_an_error_status() {
    let server = Server::start(|_| {
        response("404 Nobody Home", "Set-Cookie: headers1=1; Path=/none\r\nX-A: 1\r\nSet-Cookie: headers2=2; Path=/none\r\nX-A: 2\r\n", b"gone")
    });
    let answer = fetch_with("POST", &server.url("/rooms#part"), "cors same-origin default follow - bytes", "\n\nx-test: caf\u{e9}", b"hello");
    assert_eq!((answer.line(0), answer.status(), answer.line(2)), ("basic", "404", "Nobody Home"));
    assert_eq!((answer.line(3), answer.line(4), answer.line(5)), (server.url("/rooms").as_str(), "0", "1"));
    assert_eq!(answer.headers("set-cookie"), ["headers1=1; Path=/none", "headers2=2; Path=/none"]);
    assert_eq!(answer.headers("x-a"), ["1", "2"]);
    assert_eq!(answer.text(), "gone");
    let request = server.next_request();
    assert!(request.starts_with("POST /rooms HTTP/1.1\r\n") && request.ends_with("\r\n\r\nhello"), "{request}");
    assert!(request.contains("accept: */*\r\n") && request.contains("x-test: caf\u{fffd}\r\n"), "{request}");
}

#[test]
fn follows_redirects_and_changes_the_method_as_browsers_do() {
    let server = Server::start(|request| match path(request) {
        "/302" => response("302 Found", "Location: /end#new\r\n", b""),
        "/303" => response("303 See Other", "Location: end\r\n", b""),
        "/307" => response("307 Temporary Redirect", "Location: /end\r\n", b""),
        "/nowhere" => response("301 Moved Permanently", "", b"stay"),
        "/file" => response("302 Found", "Location: file:///etc/hosts\r\n", b""),
        "/loop" => response("302 Found", "Location: /loop\r\n", b""),
        _ => response("200 OK", "", request.lines().next().unwrap().as_bytes()),
    });
    let bytes = "cors same-origin default follow - bytes";
    let post = |path: &str| fetch_with("POST", &server.url(path), bytes, "\n\ncontent-type: text/plain", b"hello");
    let answer = post("/302");
    assert_eq!((answer.line(3), answer.line(4)), (server.url("/end").as_str(), "1"));
    assert_eq!(answer.text(), "GET /end HTTP/1.1");
    server.next_request();
    assert!(!server.next_request().contains("content-type"));
    assert_eq!(fetch_with("PUT", &server.url("/303"), bytes, "\n", b"hello").text(), "GET /end HTTP/1.1");
    assert_eq!(post("/307").text(), "POST /end HTTP/1.1");
    assert_eq!(fetch(&server.url("/nowhere")).text(), "stay");
    assert!(fetch(&server.url("/file")).head.contains("not a web address"));
    assert!(fetch(&server.url("/loop")).head.contains("too many redirects"));

    let manual = fetch_with("GET", &server.url("/302"), "cors same-origin default manual - none", "\n", b"");
    assert_eq!((manual.line(0), manual.status(), manual.line(5)), ("opaqueredirect", "0", "0"));
    let refused = fetch_with("GET", &server.url("/302"), "cors same-origin default error - none", "\n", b"");
    assert_eq!(refused.line(0), "error");
}

#[test]
fn keeps_secrets_from_the_server_that_a_redirect_leads_to() {
    let (sender, port) = channel::<u16>();
    let server = Server::start(move |request| {
        if path(request) == "/leave" {
            let port = request.lines().find_map(|line| line.strip_prefix("host: 127.0.0.1:")).unwrap();
            let _ = sender.send(port.parse().unwrap());
            return response("302 Found", &format!("Location: http://localhost:{port}/arrived\r\n"), b"");
        }
        response("200 OK", "", b"")
    });
    let rest = format!("{}\n\nauthorization: secret", server.url("/page?q=1"));
    assert_eq!(fetch_with("GET", &server.url("/leave"), DEFAULTS, &rest, b"").status(), "200");
    assert_eq!(port.recv().unwrap(), server.port);
    let (first, second) = (server.next_request(), server.next_request());
    assert!(first.contains("authorization: secret") && first.contains(&format!("referer: {}\r\n", server.url("/page?q=1"))));
    assert!(!second.contains("authorization") && second.contains(&format!("referer: {}\r\n", server.url("/"))), "{second}");

    let same_origin = fetch_with("GET", &server.url("/leave"), "same-origin same-origin default follow - none", "\n", b"");
    assert!(same_origin.head.contains("another server"), "{}", same_origin.head);
}

#[test]
fn sends_cookies_as_the_credentials_mode_says() {
    let server = Server::start(|request| match path(request) {
        "/jar/set" => response("302 Found", "Set-Cookie: jar=full; Path=/jar\r\nLocation: /jar/check\r\n", b""),
        "/jar/omitted" => response("200 OK", "Set-Cookie: omitted=1; Path=/jar\r\n", b""),
        "/jar/leave" => {
            let port = request.lines().find_map(|line| line.strip_prefix("host: localhost:")).unwrap();
            response("302 Found", &format!("Location: http://127.0.0.1:{port}/jar/check\r\n"), b"")
        }
        _ => {
            let cookie = request.lines().find_map(|line| line.strip_prefix("cookie: ")).unwrap_or("none");
            response("200 OK", "Cache-Control: no-store\r\n", cookie.as_bytes())
        }
    });
    let with = |credentials: &str, url: &str| {
        fetch_with("GET", url, &format!("cors {credentials} default follow - none"), "\n", b"").text()
    };
    assert_eq!(with("same-origin", &server.url("/jar/set")), "jar=full");
    assert_eq!(with("omit", &server.url("/jar/omitted")), "");
    assert_eq!(with("same-origin", &server.url("/jar/check")), "jar=full");
    assert_eq!(with("omit", &server.url("/jar/check")), "none");
    assert_eq!(with("same-origin", &server.other_url("/jar/leave")), "none");
    assert_eq!(with("include", &server.other_url("/jar/leave")), "jar=full");
}

#[test]
fn hands_over_the_response_while_it_arrives() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let (go, wait) = channel();
    thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        read_request(&mut stream).unwrap();
        stream.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nfirst\r\n").unwrap();
        wait.recv().unwrap();
        stream.write_all(b"6\r\nsecond\r\n").unwrap();
        wait.recv().unwrap();
    });
    let answer = fetch(&url);
    let mut out = [0; 3];
    let mut read = || {
        wait_for("a chunk", || match periberri_http_read(answer.handle, out.as_mut_ptr(), out.len()) {
            0 => None,
            length => Some(String::from_utf8(out[..length as usize].to_vec()).unwrap()),
        })
    };
    assert_eq!([read(), read()].concat(), "first");
    go.send(()).unwrap();
    assert_eq!([read(), read()].concat(), "second");
    assert_eq!(periberri_http_read(answer.handle, out.as_mut_ptr(), out.len()), 0);
    // The server hangs up without the last chunk.
    drop(go);
    assert!(answer.body().is_err_and(|reason| !reason.is_empty()));
}

#[test]
fn pauses_the_connection_while_the_game_does_not_read() {
    let total = 64 * 1024 * 1024;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let sent = Arc::<AtomicUsize>::default();
    let progress = Arc::clone(&sent);
    thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        read_request(&mut stream).unwrap();
        stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {total}\r\n\r\n").as_bytes()).unwrap();
        let chunk = vec![7; 64 * 1024];
        for _ in 0..total / chunk.len() {
            stream.write_all(&chunk).unwrap();
            progress.fetch_add(chunk.len(), Ordering::Relaxed);
        }
    });
    let answer = fetch(&url);
    let mut last = 0;
    wait_for("the pause", || {
        thread::sleep(Duration::from_millis(100));
        let now = sent.load(Ordering::Relaxed);
        std::mem::replace(&mut last, now).eq(&now).then_some(())
    });
    assert!(last < total / 2, "{last} bytes were sent to a game that reads none");
    assert_eq!(answer.body().unwrap().len(), total);
}

#[test]
fn sends_a_body_while_the_game_writes_it() {
    let server = Server::start(|request| response("200 OK", "", request.split("\r\n\r\n").nth(1).unwrap().as_bytes()));
    let write = |handle, data: &str| periberri_http_write(handle, data.as_ptr(), data.len());
    let stream = "cors same-origin default follow - stream";
    let handle = send("POST", &server.url("/"), stream, "\n", b"");
    write(handle, "one");
    wait_for("the upload", || (periberri_http_write(handle, ptr::null(), 0) == 0).then_some(()));
    let mut out = [0; 8];
    assert_eq!(periberri_http_head(handle, out.as_mut_ptr(), out.len()), 0);
    write(handle, "three");
    periberri_http_end_body(handle);
    let answer = wait_for_head(handle);
    assert_eq!(answer.text(), "3\r\none\r\n5\r\nthree\r\n0");
    assert!(server.next_request().contains("transfer-encoding: chunked"));

    let redirecting = Server::start(|_| response("307 Temporary Redirect", "Location: /\r\n", b""));
    let handle = send("POST", &redirecting.url("/"), stream, "\n", b"");
    periberri_http_end_body(handle);
    assert!(wait_for_head(handle).head.contains("which was a stream"));
}

#[test]
fn closes_the_connection_of_an_aborted_request() {
    for has_answered in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let (received, wait) = channel();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            read_request(&mut stream).unwrap();
            if has_answered {
                stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nhalf").unwrap();
            }
            received.send(()).unwrap();
            stream.set_read_timeout(Some(TIMEOUT)).unwrap();
            stream.read(&mut [0; 1])
        });
        let handle = send("GET", &url, DEFAULTS, "\n", b"");
        wait.recv_timeout(TIMEOUT).unwrap();
        if has_answered {
            wait_for_head(handle);
        }
        periberri_http_close(handle);
        // A closed connection reads as its end, and may also be reset.
        let read = server.join().unwrap();
        assert!(!matches!(&read, Err(error) if error.kind() == std::io::ErrorKind::WouldBlock), "{read:?}");
        assert_eq!(periberri_http_read(handle, ptr::null_mut(), 0), BODY_FAILED);
    }
}

#[test]
fn decodes_compressed_bodies() {
    // `hello hello hello` as the `gzip` and `zlib` modules of Python compress it.
    let gzip = b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff\xcbH\xcd\xc9\xc9W\xc8@\x90\x00\x80\x88\xf9\xe5\x11\x00\x00\x00";
    let zlib = b"x\x9c\xcbH\xcd\xc9\xc9W\xc8@\x90\x00:.\x06}";
    let server = Server::start(move |request| match path(request) {
        "/gzip" => response("200 OK", "Content-Encoding: gzip\r\n", gzip),
        "/zlib" => response("200 OK", "Content-Encoding: deflate\r\n", zlib),
        "/broken" => response("200 OK", "Content-Encoding: gzip\r\n", b"hello"),
        _ => response("200 OK", "Content-Encoding: later\r\n", b"as it is"),
    });
    let answer = fetch(&server.url("/gzip"));
    assert_eq!(answer.headers("content-encoding"), ["gzip"]);
    assert_eq!(answer.text(), "hello hello hello");
    assert!(server.next_request().contains("accept-encoding: gzip, deflate, br\r\n"));
    assert_eq!(fetch(&server.url("/zlib")).text(), "hello hello hello");
    assert_eq!(fetch(&server.url("/unknown")).text(), "as it is");
    assert!(fetch(&server.url("/broken")).body().is_err());
    server.requests.try_iter().for_each(drop);
    fetch_with("GET", &server.url("/unknown"), DEFAULTS, "\n\nrange: bytes=0-1", b"").text();
    assert!(server.next_request().contains("accept-encoding: identity\r\n"));
}

#[test]
fn uses_the_cache_as_the_cache_mode_says() {
    let server = Server::start(|request| match path(request) {
        _ if request.contains("if-none-match: \"v1\"") => response("304 Not Modified", "X-Checked: yes\r\n", b""),
        "/fresh" => response("200 OK", "Cache-Control: max-age=100\r\n", b"fresh"),
        _ => response("200 OK", "Cache-Control: no-cache\r\nETag: \"v1\"\r\n", b"stale"),
    });
    let with = |method: &str, cache: &str, path: &str| {
        let mode = if cache == "only-if-cached" { "same-origin" } else { "cors" };
        let answer = fetch_with(method, &server.url(path), &format!("{mode} same-origin {cache} follow - none"), "\n", b"");
        if answer.line(0) != "error" && method == "GET" {
            answer.body().unwrap();
        }
        (answer, server.requests.recv_timeout(Duration::from_millis(100)).ok())
    };
    assert_eq!(with("GET", "only-if-cached", "/fresh").0.line(0), "error");
    let (_, sent) = with("GET", "no-store", "/fresh");
    assert!(sent.unwrap().contains("cache-control: no-cache\r\n"));
    assert!(with("GET", "default", "/fresh").1.is_some());
    let (answer, sent) = with("GET", "default", "/fresh");
    assert!(sent.is_none() && answer.headers("age") == ["0"]);
    assert!(with("GET", "only-if-cached", "/fresh").1.is_none());
    assert!(with("GET", "no-cache", "/fresh").1.unwrap().contains("cache-control: max-age=0\r\n"));
    assert!(with("GET", "reload", "/fresh").1.is_some());
    assert!(with("DELETE", "default", "/fresh").1.is_some());
    assert!(with("GET", "default", "/fresh").1.is_some());

    assert!(!with("GET", "default", "/stale").1.unwrap().contains("if-none-match"));
    let (answer, sent) = with("GET", "default", "/stale");
    assert!(sent.unwrap().contains("if-none-match: \"v1\""));
    assert_eq!((answer.status(), answer.headers("x-checked")), ("200", vec!["yes"]));
    assert!(with("GET", "force-cache", "/stale").1.is_none());
    // A game that asks by itself sees the answer.
    let answer = fetch_with("GET", &server.url("/stale"), DEFAULTS, "\n\nif-none-match: \"v1\"", b"");
    assert_eq!((answer.status(), answer.line(5)), ("304", "0"));
}

#[test]
fn checks_the_integrity_of_the_whole_body() {
    let server = Server::start(|_| response("200 OK", "", b"hello"));
    let with = |hash: &str| fetch_with("GET", &server.url("/"), DEFAULTS, &format!("\n{hash}"), b"");
    assert_eq!(with("sha256-LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ=").text(), "hello");
    assert!(with("sha256-AAAA").head.contains("integrity"));
}

#[test]
fn answers_local_urls_and_refuses_the_others() {
    let answer = fetch("data:text/plain;charset=utf-8;base64,aGk=");
    assert_eq!((answer.status(), answer.headers("content-type")), ("200", vec!["text/plain;charset=utf-8"]));
    assert_eq!(answer.text(), "hi");
    assert_eq!(fetch("about:blank").text(), "");
    for url in ["data:nothing", "file:///etc/hosts", "blob:https://a.test/1", "http://127.0.0.1:22/"] {
        assert_eq!(fetch(url).line(0), "error", "{url}");
    }
    assert_eq!(send("GET", "/relative", DEFAULTS, "\n", b""), 0);
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let unreachable = fetch(&format!("http://127.0.0.1:{port}/"));
    assert!(unreachable.head.starts_with("error\n") && unreachable.head.contains("refused"), "{}", unreachable.head);
}

#[test]
fn has_no_body_where_http_allows_none() {
    let server = Server::start(|request| {
        if request.starts_with("HEAD") { b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 9\r\n\r\n".to_vec() } else { response("204 No Content", "", b"") }
    });
    let head = fetch_with("HEAD", &server.url("/"), DEFAULTS, "\n", b"");
    assert_eq!((head.status(), head.line(5), head.headers("content-length")), ("200", "0", vec!["9"]));
    let empty = fetch_with("POST", &server.url("/"), DEFAULTS, "\n", b"");
    assert_eq!((empty.status(), empty.line(5)), ("204", "0"));
    server.next_request();
    assert!(server.next_request().contains("content-length: 0\r\n"));
}

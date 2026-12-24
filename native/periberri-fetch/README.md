# `periberri-fetch`

HTTP requests and WebSocket connections for games compiled with PerryTS. `hal.net.fetch` and `hal.net.connectWebSocket` of `@periberri/hal/native` call it on every system.

One thread runs all requests, with `hyper` and over HTTP/1.1 or HTTP/2. Each WebSocket connection has a thread of its own. The game asks for responses and events on a timer. TLS comes from `rustls`, with the root certificates of `webpki-roots`.

## How it follows the Fetch Standard

`hal.net.fetch` takes and returns what `fetch` does in the [Fetch Standard](https://fetch.spec.whatwg.org/), as of 21 December 2026. The classes come from [`@periberri/fetch`](../../pkgs/fetch) and are the same in browsers. Everything between a request and its response is in `src/http/` of this crate. Browsers do that part themselves.

- **Yes** means that it works as the standard says.
- **Own** means that native games do something else, for the reason given.
- **No** means that it is missing.

### API

| Item | Support | Notes |
| --- | --- | --- |
| `fetch(input, init)` | Yes | A native game has no page, so a relative URL is a `TypeError`. |
| `Headers` | Yes | Joins repeated headers, and has `getSetCookie()`. |
| `Request` | Yes | All members of `RequestInit` are checked. |
| `Response` | Yes | With `error()`, `redirect()`, `json()` and `clone()`. |
| Reading a body | Yes | `arrayBuffer()`, `blob()`, `bytes()`, `formData()`, `json()`, `text()` and `textStream()`. |
| `BodyInit` | Yes | Strings, bytes, `URLSearchParams`, `Blob`, `FormData` and streams. |
| `ReadableStream` | Own | Has `getReader()`, `cancel()`, `tee()` and `for await`, but no `pipeTo()`, `pipeThrough()` or BYOB readers. Those belong to the Streams Standard and need its other classes. |
| `Blob`, `File`, `FormData` | Yes | They hold their content in memory. |
| Errors | Yes | A network error is a `TypeError` that says why. An abort rejects with the reason of the signal, which is an `AbortError` by default. |
| `fetchLater()` | No | It sends when a page is closed, and a game has none. |

### Options of a request

| Option | Support | Notes |
| --- | --- | --- |
| `method`, `headers`, `body` | Yes | |
| `signal` | Yes | Closes the connection, before and after the response starts. |
| `duplex`, streamed bodies | Own | The standard refuses a stream over HTTP/1.1. Native games send it in chunks, as Node does, because game servers often have no HTTP/2. |
| `redirect` | Yes | Up to 20 redirects. `manual` gives an `opaqueredirect` response. |
| `credentials` | Own | See "Origin" below. |
| `cache` | Yes | All modes. See "Cache" below. |
| `integrity` | Yes | SHA-256, SHA-384 and SHA-512. The response comes once the whole body has been checked. |
| `referrer`, `referrerPolicy` | Own | The policies work, also those that a redirect sets. Nothing is sent by default, because there is no page whose address could be sent. |
| `mode` | Own | `same-origin` refuses redirects to other servers. `no-cors` limits methods and headers, but the response can be read. |
| `keepalive` | Own | Has no effect. A request ends with the game, so the limit of 64 KiB does not apply either. |
| `priority` | Own | Has no effect, which the standard allows. |
| `window` | Yes | Can only be `null`. |

### Between the request and the response

| Item | Support | Notes |
| --- | --- | --- |
| Streamed responses | Yes | The connection pauses when 1 MiB waits for the game. |
| Backpressure for streamed requests | Yes | The stream is read further when less than 64 KiB wait. |
| Repeated headers | Yes | |
| `Content-Encoding` | Yes | `gzip`, `deflate` and `br`. Without `zstd`, whose C library is a part of the runtime of Perry already. |
| Cookies | Own | Follow RFC 6265 with public suffixes and the prefixes `__Host-` and `__Secure-`. They are kept in memory only, because a file with them would be a secret on the disk of the player. `SameSite` has no meaning without sites. |
| `Strict-Transport-Security` | Own | Kept in memory only. HTTPS records of DNS are not looked up. |
| `data:` and `about:blank` | Yes | |
| `blob:` | No | There is no `URL.createObjectURL()`. It is a network error. |
| `file:` | Yes | A network error, which the standard leaves open. Use `hal.storage`. |
| Blocked ports | Yes | |
| Status 421 | Yes | Sent once more over a new connection. |
| Status 401 | Own | Returned as it is. There is no window that asks for a password. |
| Proxies | No | The proxy settings of the system and `HTTPS_PROXY` are ignored. |
| Early hints, service workers, resource timing, Content Security Policy | No | They serve pages. |

### Origin

The standard compares each URL with the origin of the page. A native game has no page. It treats a request as if a page from the server of its first URL had sent it. That decides the rest:

- **`credentials: 'same-origin'`**, the default, sends and stores cookies. It stops once a redirect leads to another server. `include` goes on.
- **CORS is not checked**, and no preflight is sent. CORS protects what a browser knows about its user from the pages of strangers. A game runs only its own code, and has only its own cookies.
- **No `Origin` and no `Sec-Fetch-*` headers are sent.** They would claim a page that does not exist.
- **Forbidden request headers stay forbidden.** `Host`, `Content-Length` and others would break the message, and `Cookie` and `Referer` have options of their own. A game that sets one behaves the same in browsers.
- **`Set-Cookie` can be read** from a response. Browsers hide it from pages, but it is no secret from the program that keeps the cookies.
- **Mixed content is blocked for redirects.** A request to HTTPS does not follow one to plain HTTP, except to the same machine. A request that starts with HTTP is allowed, because servers in a local network rarely have certificates.
- **Every response has the type `basic`**, unless it is an `opaqueredirect`.

### Cache

Responses are kept in memory after RFC 9111, up to 4 MiB each and 16 MiB together. They are gone when the game ends. Only complete answers to `GET` are kept. `stale-while-revalidate` is ignored: an old response is checked first.

## Why it exists

Perry has its own `fetch` and `WebSocket`. Neither works on iOS with Perry 0.5.1665.

1. **There is no WebSocket library for iOS.** Perry publishes no `@perryts/perry-ext-aarch64-apple-ios` or `-ios-sim`. A program that mentions `WebSocket` does not compile.
2. **The library with `fetch` crashes the game at its first regular expression.** The two look unrelated. They meet in the libraries that Perry links:

   - Perry has two libraries. `libperry_runtime.a` is the runtime: memory, objects, regular expressions. `libperry_stdlib.a` has extras such as `fetch`, and a copy of the runtime inside.
   - A game that uses `fetch` links both. The linker takes the runtime out of `libperry_stdlib.a`, and the game starts that copy.
   - The iOS build of `libperry_stdlib.a` was made without the regular expression functions, such as `js_regexp_literal`. The linker finds them in `libperry_runtime.a` and takes them from there, with the parts of that runtime they need.
   - The game now has two runtimes, and only one was started. The first regular expression makes an object in the other one. That one has no table of object shapes yet, so it prints `Perry ShapeId space exhausted` and aborts.
   - Calling `fetch` is not needed for this. Perry links the library as soon as a name such as `fetch` appears, also as a method or a string. `hal.net.fetch` was enough, so it hit every game. `@periberri/gui` has a regular expression at the top of a module, and a game with a GUI crashed before its first frame.

   iOS builds therefore link `native/perry-ios-stdlib` in place of `libperry_stdlib.a`. That leaves one runtime, and no `fetch`.

macOS and Windows do not have these problems. They and Linux use this crate too, so that a game behaves the same everywhere.

## When it can go

This crate and `native/perry-ios-stdlib` can go once a release of Perry fixes both. To check, compile this program with that release, without the settings of `ios_sdk.rs`, and run it in the simulator.

```ts
const pattern = /a(b+)/;
console.log('regex', pattern.exec('xabbb')?.[1]);
fetch('https://example.com/').then((res) => console.log('fetch', res.status));
const socket = new WebSocket('wss://example.com/');
socket.onerror = () => console.log('WebSocket works, and the server refused');
```

```bash
perry compile check.ts --target ios-simulator -o check
```

It has to compile, and print all three lines. If only the second problem is fixed, `native/perry-ios-stdlib` can go and this crate stays.

Then remove these as well:

- `network.native.ts` in `pkgs/hal/src/native/`, and `NativeFetchBindings` in `index.ts` beside it. `network.ts` works with the `fetch` and `WebSocket` of Perry as it is.
- In `pkgs/app/scripts/stageNativeProject.mjs`, the step that puts `network.native.ts` in place, and the uses of `@periberri/fetch-native`.
- In `pkgs/app/src-tauri/src/ios_sdk.rs`, `PERRY_LIB_DIR` and what prepares it.
- `periberri-fetch` in `NATIVE_PACKAGES` of `pkgs/app/scripts/packEngine.mjs`.

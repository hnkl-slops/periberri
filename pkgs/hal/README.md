# `@periberri/hal`

Seven interfaces that separate the engine from the platform, with implementations for the browser, for native builds and for tests.

| Interface | Responsibility | Web (`@periberri/hal/web`) | Native (`@periberri/hal/native`) | Tests (`@periberri/hal`) |
| :--- | :--- | :--- | :--- | :--- |
| `GpuDevice` | Buffers, textures, WGSL shaders, pipelines, render passes | `navigator.gpu` | `NativeGpuDevice` (`periberri-wgpu`) | `HeadlessGpuDevice` |
| `WindowSurface` | Size, pixel ratio, frame loop, fullscreen | `<canvas>` + `requestAnimationFrame` | `NativeWindowSurface` | `HeadlessWindowSurface` |
| `InputDevice` | Keyboard, mouse, pointer lock, gamepad, touch | DOM events + Gamepad API | `NativeInputDevice` | `HeadlessInputDevice` |
| `AudioSink` | Mixes and plays the sounds of `AudioMixer` | Web Audio API | `NativeAudioSink` (`periberri-audio`) | `HeadlessAudioSink` |
| `WorkerPool` | Job queue that passes `ArrayBuffer`s | `InlineWorkerPool` | `InlineWorkerPool` | `InlineWorkerPool` |
| `NetTransport` | `fetch`, `WebSocket`, `PeerChannel`, `PeerConnection` | `WebNetTransport` | `NativeNetTransport` | `createLoopbackTransportPair()` |
| `AssetStorage` | `.pak` reads and saves | `fetch` + IndexedDB | Node `fs` | `MemoryAssetStorage` |

## Input events

`InputDevice.getFrameEvents()` returns the key, mouse button and touch events since the last `endFrame()`, oldest first.
A finger starts with `touchStart` and ends with `touchEnd`, or with `touchCancel` when the system takes it over. `getTouches()` gives the position of each finger in between, under the same `id`.
The first finger also acts as the mouse with its left button, on every platform. `setTouchAreas()` names the places where a finger never does, and `TouchControls` of `@periberri/core` calls it for the sticks and buttons it follows.
A press and release inside one frame appear there, though `isKeyDown()` never sees them.
`ActionMapStack.justPressed()` in `@periberri/core` reads them.
An auto-repeat of a held key is a `keyDown` with `repeat: true`.

`InputDevice.setTextInput()` opens a text field, or closes it with `null`. While one is open, `text` events carry what is typed, pasted or picked in an IME, and `composition` events what an IME shows until then. The place of the caret decides where the IME opens its candidates. On iOS and phones the keyboard comes up. `GuiRoot.readTextInput()` of `@periberri/gui` calls it for the `TextInput` with the focus, so a game seldom does.

`InputDevice.preventBrowserDefaults()` names the keys and key combinations whose browser default the game takes over, such as Tab, Space or Ctrl+S, and can suppress the right-click menu.
The native and headless implementations ignore it.
A browser does not let a page take over some combinations, such as Ctrl+W and Ctrl+T.

## Current limits

- **Native:** pass `ffi` to `createNativeHal()` to open a real window and draw through `wgpu`. The bindings come from `native/periberri-wgpu`, and builds are set up for macOS, Windows, Linux and iOS. Without `ffi`, it uses the test implementations and Node `fs`.
- **Aspect ratio:** `aspectRatio` and `letterboxColor` of `createNativeHal()` keep the shape of the game in a desktop window, with bars beside it. In a browser, place the canvas in an element of your own, and pass that as `fullscreenElement` to `createWebHal()`.
- **Native input:** gamepads are not reported. Touches are reported on iOS only.
- **Workers:** `InlineWorkerPool` runs jobs on the calling thread. `WebWorkerPool` exists, but `createWebHal()` does not use it.
- **Peer connections:** the web `PeerChannel` uses `BroadcastChannel`, so it reaches only other tabs of the same site. `connectPeer()` connects two peers over WebRTC, and leaves carrying their signals to the caller; `joinRoom()` in `@periberri/net` does that. Native builds have no `connectPeer()`.
- **Hidden pages:** a browser stops the frame loop of a hidden page. Set `window.runInBackground` to keep it going, about 30 times a second.

## Usage

```ts
import {
  HeadlessGpuDevice,
  GpuBufferUsage,
  createLoopbackTransportPair,
} from '@periberri/hal';
import { createNativeHal } from '@periberri/hal/native';

// Deterministic local multiplayer transport pair
const { a, b, step } = createLoopbackTransportPair('host', 'client', {
  latencyTicks: 2,
  unreliableDropRate: 0.1,
  seed: 42,
});
a.send('client', new Uint8Array([1, 2, 3]), 'reliable');
step();
step();
const packets = b.poll();

// Without FFI bindings this uses the headless implementations and Node fs
const hal = createNativeHal({ saveDir: './saves' });
await hal.storage.writeSave('slot_001', new Uint8Array([1, 2, 3]));
hal.destroy();
```

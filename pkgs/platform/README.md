# `@periberri/platform`

An interface for store features such as achievements and cloud saves (`PlatformService`), kept apart from `@periberri/hal`.

It does not connect to Steam yet. The functions `SteamPlatformService` expects do not match the ones `native/periberri-steam` exports, and the only bindings included are a mock for tests.

## Architecture

- **`PlatformService`**: Unified interface covering lifecycle hooks (`preGraphicsInit`, `markGraphicsInitialized`, `pumpCallbacks`), overlay integration (`isOverlayActive`, `onOverlayChanged`, `requiresContinuousPresent`, `shouldMaskInput`), achievements, rich presence, auth session tickets, and cloud saves.
- **`NoopPlatformService`**: Does nothing. Use it where there is no store.
- **`SteamPlatformService`**: Calls the functions you pass as `SteamFfiBindings`. `markGraphicsInitialized()` throws `SteamOrderingError` if `preGraphicsInit()` has not run, because the Steam overlay has to start before `wgpu` creates its surface. Your code must call both.

## Usage

```ts
import { SteamPlatformService, createMockSteamFfi } from '@periberri/platform';

const mock = createMockSteamFfi();
const platform = new SteamPlatformService({ appId: 480, ffi: mock.ffi });

// 1. MUST run before window/GPU creation so Steam Overlay hooks swapchain creation
platform.preGraphicsInit();
platform.markGraphicsInitialized();

// 2. Drive per-frame inside your game loop
platform.pumpCallbacks();
if (platform.shouldMaskInput()) {
  // Pause or ignore gameplay input while Steam Overlay has focus
}
```

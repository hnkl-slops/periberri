# `periberri-steam`

Steamworks support, kept separate from the engine's core packages.

With the SDK enabled, only startup, shutdown, callbacks and the running check reach Steam. Achievements, cloud saves and auth tickets are stored or generated in memory. Overlay events come only from the simulate function.

## Architecture & Invariants

- **Opt-in SDK Linkage (`--features steamworks-sdk`)**:
  - Declares raw `unsafe extern "C"` bindings for `SteamAPI_Init`, `SteamAPI_Shutdown`, `SteamAPI_RunCallbacks`, and `SteamAPI_IsSteamRunning`.
  - When disabled (default), runs a local simulation, plus `NoopPlatformService` which does nothing.
- **Steam Overlay Integration**:
  - Tracks `pre_graphics_init_called` (must be invoked before `periberri-wgpu` initializes graphics).
  - Supports `GameOverlayActivated` hooks (`on_overlay_activated` / `simulate_overlay_activated`) pumped via `run_callbacks()` to drive `periberri-wgpu`'s `force_continuous_present` and `input_masked`.
- **In-memory services**: achievement store, cloud save store, and `PLST` ticket generation.

## Rust 2024 C-ABI Exports

- `periberri_steam_pre_graphics_init` / `periberri_steam_is_pre_graphics_init_called` / `periberri_steam_is_initialized` / `periberri_steam_shutdown`
- `periberri_steam_run_callbacks` / `periberri_steam_is_overlay_active` / `periberri_steam_simulate_overlay` / `periberri_steam_set_overlay_callback`
- `periberri_steam_unlock_achievement` / `periberri_steam_is_achievement_unlocked`
- `periberri_steam_cloud_write` / `periberri_steam_cloud_read` / `periberri_steam_cloud_delete`
- `periberri_steam_get_auth_ticket`

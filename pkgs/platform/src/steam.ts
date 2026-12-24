/**
 * Opt-in Steamworks `PlatformService` wrapping `native/periberri-steam` FFI bindings.
 *
 * Enforces the Steam Overlay + wgpu lifecycle invariant:
 *   `preGraphicsInit()` (SteamAPI_Init) MUST execute BEFORE window / GPU swapchain creation.
 */

import type { AuthSessionTicket, OverlayChangeCallback, PlatformService } from './types.ts';

/**
 * C-ABI bindings matching `native/periberri-steam` Rust crate.
 */
export interface SteamFfiBindings {
  periberri_steam_init(appId: number): boolean;
  periberri_steam_shutdown(): void;
  periberri_steam_run_callbacks(): void;
  periberri_steam_is_overlay_active(): boolean;
  periberri_steam_is_overlay_enabled?(): boolean;
  periberri_steam_unlock_achievement(id: string): boolean;
  periberri_steam_get_achievement(id: string): boolean;
  periberri_steam_set_rich_presence(key: string, value: string): boolean;
  periberri_steam_clear_rich_presence(): void;
  periberri_steam_get_auth_ticket(identity: string): { handle: number; ticket: Uint8Array };
  periberri_steam_cloud_write(name: string, data: Uint8Array): boolean;
  periberri_steam_cloud_read(name: string): Uint8Array | null;
}

export interface SteamPlatformOptions {
  readonly appId: number;
  readonly ffi: SteamFfiBindings;
  /**
   * When `true` (default), enforces that `preGraphicsInit()` completes before
   * `markGraphicsInitialized()` so Steam Overlay can hook swapchain creation.
   */
  readonly strictOrdering?: boolean;
  /**
   * When `true` (default), keeps `requiresContinuousPresent()` true whenever the
   * Steam Overlay is enabled or active so vsync presentation never stalls the overlay.
   */
  readonly continuousPresentWhenOverlayEnabled?: boolean;
}

export class SteamOrderingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SteamOrderingError';
  }
}

export class SteamPlatformService implements PlatformService {
  readonly name = 'steam';
  readonly appId: number;
  initialized = false;

  private readonly ffi: SteamFfiBindings;
  private readonly strictOrdering: boolean;
  private readonly continuousPresentWhenOverlayEnabled: boolean;
  private graphicsInitialized = false;
  private overlayActive = false;
  private readonly overlayListeners = new Set<OverlayChangeCallback>();

  constructor(options: SteamPlatformOptions) {
    this.appId = options.appId;
    this.ffi = options.ffi;
    this.strictOrdering = options.strictOrdering ?? true;
    this.continuousPresentWhenOverlayEnabled = options.continuousPresentWhenOverlayEnabled ?? true;
  }

  preGraphicsInit(): void {
    if (this.initialized) return;
    if (this.strictOrdering && this.graphicsInitialized) {
      throw new SteamOrderingError(
        'SteamPlatformService.preGraphicsInit() was called AFTER graphics initialization. ' +
          'SteamAPI_Init MUST run before window and wgpu surface creation so Steam Overlay can hook swapchain creation.',
      );
    }
    const ok = this.ffi.periberri_steam_init(this.appId);
    if (!ok) {
      throw new Error(`SteamAPI_Init failed for appId ${this.appId}`);
    }
    this.initialized = true;
    this.overlayActive = this.ffi.periberri_steam_is_overlay_active();
  }

  markGraphicsInitialized(): void {
    this.graphicsInitialized = true;
    if (this.strictOrdering && !this.initialized) {
      throw new SteamOrderingError(
        'Graphics initialization started before SteamPlatformService.preGraphicsInit(). ' +
          'Call platform.preGraphicsInit() prior to creating the window and GPU device.',
      );
    }
  }

  pumpCallbacks(): void {
    if (!this.initialized) return;
    this.ffi.periberri_steam_run_callbacks();
    const nextActive = this.ffi.periberri_steam_is_overlay_active();
    if (nextActive !== this.overlayActive) {
      this.overlayActive = nextActive;
      for (const cb of this.overlayListeners) {
        cb(nextActive);
      }
    }
  }

  isOverlayActive(): boolean {
    return this.initialized && this.overlayActive;
  }

  onOverlayChanged(cb: OverlayChangeCallback): () => void {
    this.overlayListeners.add(cb);
    return () => {
      this.overlayListeners.delete(cb);
    };
  }

  requiresContinuousPresent(): boolean {
    if (!this.initialized) return false;
    if (this.overlayActive) return true;
    if (this.continuousPresentWhenOverlayEnabled) {
      return this.ffi.periberri_steam_is_overlay_enabled?.() ?? true;
    }
    return false;
  }

  shouldMaskInput(): boolean {
    return this.isOverlayActive();
  }

  unlockAchievement(id: string): boolean {
    if (!this.initialized) return false;
    return this.ffi.periberri_steam_unlock_achievement(id);
  }

  isAchievementUnlocked(id: string): boolean {
    if (!this.initialized) return false;
    return this.ffi.periberri_steam_get_achievement(id);
  }

  setRichPresence(key: string, value: string): void {
    if (!this.initialized) return;
    this.ffi.periberri_steam_set_rich_presence(key, value);
  }

  clearRichPresence(): void {
    if (!this.initialized) return;
    this.ffi.periberri_steam_clear_rich_presence();
  }

  async getAuthSessionTicket(identity = ''): Promise<AuthSessionTicket> {
    if (!this.initialized) {
      throw new Error('SteamPlatformService is not initialized');
    }
    const res = this.ffi.periberri_steam_get_auth_ticket(identity);
    return {
      handle: res.handle,
      ticket: res.ticket.slice(),
      provider: 'steam',
    };
  }

  async cloudSaveWrite(name: string, data: Uint8Array): Promise<boolean> {
    if (!this.initialized) return false;
    return this.ffi.periberri_steam_cloud_write(name, data);
  }

  async cloudSaveRead(name: string): Promise<Uint8Array | null> {
    if (!this.initialized) return null;
    const raw = this.ffi.periberri_steam_cloud_read(name);
    return raw ? raw.slice() : null;
  }

  shutdown(): void {
    if (!this.initialized) return;
    this.ffi.periberri_steam_shutdown();
    this.initialized = false;
    this.overlayActive = false;
    this.overlayListeners.clear();
  }
}

export interface MockSteamController {
  readonly ffi: SteamFfiBindings;
  setOverlayActive(active: boolean): void;
  setOverlayEnabled(enabled: boolean): void;
  readonly callbacksPumped: number;
  readonly richPresence: ReadonlyMap<string, string>;
  readonly achievements: ReadonlySet<string>;
}

/**
 * In-memory mock `SteamFfiBindings` for deterministic unit and integration testing.
 */
export function createMockSteamFfi(): MockSteamController {
  let initialized = false;
  let overlayActive = false;
  let overlayEnabled = true;
  let callbacksPumped = 0;
  let nextTicketHandle = 1;
  const achievements = new Set<string>();
  const richPresence = new Map<string, string>();
  const cloudFiles = new Map<string, Uint8Array>();

  const ffi: SteamFfiBindings = {
    periberri_steam_init(_appId: number): boolean {
      initialized = true;
      return true;
    },
    periberri_steam_shutdown(): void {
      initialized = false;
      overlayActive = false;
    },
    periberri_steam_run_callbacks(): void {
      if (initialized) callbacksPumped += 1;
    },
    periberri_steam_is_overlay_active(): boolean {
      return initialized && overlayActive;
    },
    periberri_steam_is_overlay_enabled(): boolean {
      return initialized && overlayEnabled;
    },
    periberri_steam_unlock_achievement(id: string): boolean {
      if (!initialized) return false;
      achievements.add(id);
      return true;
    },
    periberri_steam_get_achievement(id: string): boolean {
      return initialized && achievements.has(id);
    },
    periberri_steam_set_rich_presence(key: string, value: string): boolean {
      if (!initialized) return false;
      richPresence.set(key, value);
      return true;
    },
    periberri_steam_clear_rich_presence(): void {
      richPresence.clear();
    },
    periberri_steam_get_auth_ticket(identity: string): { handle: number; ticket: Uint8Array } {
      const encoded = new TextEncoder().encode(`steam-ticket:${identity || 'default'}`);
      return { handle: nextTicketHandle++, ticket: encoded };
    },
    periberri_steam_cloud_write(name: string, data: Uint8Array): boolean {
      if (!initialized) return false;
      cloudFiles.set(name, data.slice());
      return true;
    },
    periberri_steam_cloud_read(name: string): Uint8Array | null {
      if (!initialized) return null;
      return cloudFiles.get(name)?.slice() ?? null;
    },
  };

  return {
    ffi,
    setOverlayActive(active: boolean): void {
      overlayActive = active;
    },
    setOverlayEnabled(enabled: boolean): void {
      overlayEnabled = enabled;
    },
    get callbacksPumped(): number {
      return callbacksPumped;
    },
    richPresence,
    achievements,
  };
}

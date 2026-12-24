/**
 * Opt-in distribution platform service abstraction (Steamworks / EOS / Game Center / No-op).
 *
 * Keeps core HAL clean: non-storefront builds link only `NoopPlatformService`.
 */

export interface AuthSessionTicket {
  readonly ticket: Uint8Array;
  readonly handle: number;
  readonly provider: string;
}

export type OverlayChangeCallback = (active: boolean) => void;

export interface PlatformService {
  readonly name: string;
  readonly initialized: boolean;

  /**
   * Lifecycle hook that MUST run BEFORE window/GPU swapchain initialization so
   * platform overlays (e.g. Steam Overlay) can hook DX12/Vulkan/Metal creation.
   */
  preGraphicsInit(): void;

  /**
   * Notifies the platform service that graphics/window creation is starting.
   * Services with strict ordering requirements (like Steamworks) throw if
   * `preGraphicsInit()` has not been called yet.
   */
  markGraphicsInitialized(): void;

  /** Called at the start of every frame to pump native SDK callbacks. */
  pumpCallbacks(): void;

  /** Whether the platform overlay is currently open over the game window. */
  isOverlayActive(): boolean;

  /** Subscribes to overlay open/close transitions. Returns unsubscribe function. */
  onOverlayChanged(cb: OverlayChangeCallback): () => void;

  /** Whether the renderer must present every frame to avoid freezing the overlay. */
  requiresContinuousPresent(): boolean;

  /** Whether gameplay input should be masked (e.g. while overlay has focus). */
  shouldMaskInput(): boolean;

  unlockAchievement(id: string): boolean;
  isAchievementUnlocked(id: string): boolean;

  setRichPresence(key: string, value: string): void;
  clearRichPresence(): void;

  getAuthSessionTicket(identity?: string): Promise<AuthSessionTicket>;

  cloudSaveWrite(name: string, data: Uint8Array): Promise<boolean>;
  cloudSaveRead(name: string): Promise<Uint8Array | null>;

  shutdown(): void;
}

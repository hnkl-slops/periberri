import type { AuthSessionTicket, OverlayChangeCallback, PlatformService } from './types.ts';

/**
 * Platform service that does nothing, for Web/WASM, itch.io, mobile,
 * and standalone builds without a storefront SDK.
 */
export class NoopPlatformService implements PlatformService {
  readonly name = 'noop';
  initialized = false;

  preGraphicsInit(): void {
    this.initialized = true;
  }

  markGraphicsInitialized(): void {
    // No ordering constraints for No-op provider.
  }

  pumpCallbacks(): void {
    // No-op
  }

  isOverlayActive(): boolean {
    return false;
  }

  onOverlayChanged(_cb: OverlayChangeCallback): () => void {
    return () => {};
  }

  requiresContinuousPresent(): boolean {
    return false;
  }

  shouldMaskInput(): boolean {
    return false;
  }

  unlockAchievement(_id: string): boolean {
    return false;
  }

  isAchievementUnlocked(_id: string): boolean {
    return false;
  }

  setRichPresence(_key: string, _value: string): void {
    // No-op
  }

  clearRichPresence(): void {
    // No-op
  }

  async getAuthSessionTicket(_identity?: string): Promise<AuthSessionTicket> {
    return {
      ticket: new Uint8Array(0),
      handle: 0,
      provider: 'noop',
    };
  }

  async cloudSaveWrite(_name: string, _data: Uint8Array): Promise<boolean> {
    return false;
  }

  async cloudSaveRead(_name: string): Promise<Uint8Array | null> {
    return null;
  }

  shutdown(): void {
    this.initialized = false;
  }
}

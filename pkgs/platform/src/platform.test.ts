import { describe, expect, it } from 'vitest';
import {
  NoopPlatformService,
  SteamOrderingError,
  SteamPlatformService,
  createMockSteamFfi,
} from './index.ts';

describe('@periberri/platform', () => {
  it('provides safe zero-overhead NoopPlatformService defaults', async () => {
    const noop = new NoopPlatformService();
    noop.preGraphicsInit();
    noop.markGraphicsInitialized();
    noop.pumpCallbacks();

    expect(noop.initialized).toBe(true);
    expect(noop.isOverlayActive()).toBe(false);
    expect(noop.requiresContinuousPresent()).toBe(false);
    expect(noop.shouldMaskInput()).toBe(false);
    expect(noop.unlockAchievement('ACH_FIRST')).toBe(false);
    expect(await noop.cloudSaveWrite('slot_001.psav', new Uint8Array([1, 2]))).toBe(false);
    expect(await noop.cloudSaveRead('slot_001.psav')).toBeNull();
    const ticket = await noop.getAuthSessionTicket();
    expect(ticket.provider).toBe('noop');
    expect(ticket.ticket.byteLength).toBe(0);
    noop.shutdown();
    expect(noop.initialized).toBe(false);
  });

  it('enforces preGraphicsInit BEFORE graphics initialization in SteamPlatformService', () => {
    const mock1 = createMockSteamFfi();
    const steam1 = new SteamPlatformService({ appId: 480, ffi: mock1.ffi });

    // Graphics init before preGraphicsInit MUST throw SteamOrderingError
    expect(() => steam1.markGraphicsInitialized()).toThrow(SteamOrderingError);
    // And calling preGraphicsInit after graphics init also throws SteamOrderingError
    expect(() => steam1.preGraphicsInit()).toThrow(SteamOrderingError);
  });

  it('manages Steam Overlay callbacks, input masking, continuous present, achievements, auth, and cloud saves', async () => {
    const mock = createMockSteamFfi();
    const steam = new SteamPlatformService({ appId: 480, ffi: mock.ffi });

    // Correct startup sequence: preGraphicsInit BEFORE markGraphicsInitialized
    steam.preGraphicsInit();
    steam.markGraphicsInitialized();
    expect(steam.initialized).toBe(true);
    expect(steam.requiresContinuousPresent()).toBe(true);
    expect(steam.shouldMaskInput()).toBe(false);

    const overlayEvents: boolean[] = [];
    const unsub = steam.onOverlayChanged((active) => overlayEvents.push(active));

    mock.setOverlayActive(true);
    steam.pumpCallbacks();
    expect(mock.callbacksPumped).toBe(1);
    expect(steam.isOverlayActive()).toBe(true);
    expect(steam.shouldMaskInput()).toBe(true);
    expect(steam.requiresContinuousPresent()).toBe(true);
    expect(overlayEvents).toEqual([true]);

    mock.setOverlayActive(false);
    steam.pumpCallbacks();
    expect(steam.isOverlayActive()).toBe(false);
    expect(steam.shouldMaskInput()).toBe(false);
    expect(overlayEvents).toEqual([true, false]);
    unsub();

    // Achievements & Rich Presence
    expect(steam.unlockAchievement('ACH_WIN')).toBe(true);
    expect(steam.isAchievementUnlocked('ACH_WIN')).toBe(true);
    steam.setRichPresence('status', 'Chapter 1');
    expect(mock.richPresence.get('status')).toBe('Chapter 1');
    steam.clearRichPresence();
    expect(mock.richPresence.size).toBe(0);

    // Auth Session Ticket
    const ticket = await steam.getAuthSessionTicket('periberri-server');
    expect(ticket.provider).toBe('steam');
    expect(ticket.handle).toBeGreaterThan(0);
    expect(new TextDecoder().decode(ticket.ticket)).toBe('steam-ticket:periberri-server');

    // Steam Cloud Save
    const saveData = new Uint8Array([0x50, 0x53, 0x41, 0x56, 1, 2, 3]);
    expect(await steam.cloudSaveWrite('slot_001.psav', saveData)).toBe(true);
    expect(await steam.cloudSaveRead('slot_001.psav')).toEqual(saveData);

    steam.shutdown();
    expect(steam.initialized).toBe(false);
    expect(steam.requiresContinuousPresent()).toBe(false);
  });
});

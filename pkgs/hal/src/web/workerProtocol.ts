/**
 * Messages between `hostWorkerGame` on the main thread and `createWorkerHal` in the game's worker.
 * Both sides import their message shapes from here only, so the two ends cannot drift apart.
 */

import type {
  BrowserDefaultRules,
  GamepadSnapshot,
  IceServer,
  InputDeviceEvent,
  PeerSignal,
  PlatformMixer,
  ReliabilityMode,
  TextInputField,
  TouchArea,
  TouchPoint,
  WindowSize,
} from '../index.ts';

/** What the main thread knows of the page and the canvas, sent whole whenever any of it changes. */
export interface WorkerWindowState {
  readonly size: WindowSize;
  readonly hidden: boolean;
  readonly fullscreen: boolean;
}

/** Input that reached the main thread since the last snapshot. Deltas and events add up; the rest replaces. */
export interface WorkerInputSnapshot {
  readonly events: readonly InputDeviceEvent[];
  readonly mouseX: number;
  readonly mouseY: number;
  readonly mouseDeltaX: number;
  readonly mouseDeltaY: number;
  readonly wheelDeltaX: number;
  readonly wheelDeltaY: number;
  readonly pointerLocked: boolean;
  readonly touches: readonly TouchPoint[];
  readonly gamepads: readonly GamepadSnapshot[];
}

/** The worker asks for its canvas and ports once its listener is in place, so the answer cannot arrive too early. */
export interface WorkerGameReady {
  readonly type: 'periberri:ready';
}

/** Posted on the `Worker` itself once, to hand over the canvas and the ports every later message goes through. */
export interface WorkerGameInit {
  readonly type: 'periberri:init';
  readonly canvas: OffscreenCanvas;
  /** Carries `HostToWorkerMessage` and `WorkerToHostMessage`. */
  readonly port: MessagePort;
  readonly window: WorkerWindowState;
  readonly title: string;
  /** The page's `document.baseURI`. Relative URLs of the game resolve against it, as they would on the page. */
  readonly pageUrl: string;
}

/** A call of a method of `PlatformMixer` that needs no answer, with its arguments. */
type MixerCall = {
  [Method in Exclude<keyof PlatformMixer, 'speakerLevel' | 'takeEnded'>]: [
    method: Method,
    ...args: Parameters<PlatformMixer[Method]>,
  ];
}[Exclude<keyof PlatformMixer, 'speakerLevel' | 'takeEnded'>];

export type HostToWorkerMessage =
  | { readonly type: 'input'; readonly input: WorkerInputSnapshot }
  | { readonly type: 'window'; readonly window: WorkerWindowState }
  | { readonly type: 'peerSignal'; readonly id: number; readonly signal: PeerSignal }
  | { readonly type: 'peerOpen'; readonly id: number }
  | { readonly type: 'peerMessage'; readonly id: number; readonly data: Uint8Array; readonly channel: ReliabilityMode }
  | { readonly type: 'peerClosed'; readonly id: number }
  /** The voices that ended since the last time, and how loud each speaker is right now, by its bus. */
  | {
      readonly type: 'sound';
      readonly running: boolean;
      readonly ended: readonly number[];
      readonly levels: readonly (readonly [bus: number, level: number])[];
    };

export type WorkerToHostMessage =
  | { readonly type: 'requestPointerLock' }
  | { readonly type: 'exitPointerLock' }
  | { readonly type: 'preventBrowserDefaults'; readonly rules: BrowserDefaultRules }
  | { readonly type: 'setTouchAreas'; readonly areas: readonly TouchArea[] }
  | { readonly type: 'setTextInput'; readonly field: TextInputField | null }
  | { readonly type: 'setTitle'; readonly title: string }
  | { readonly type: 'setFullscreen'; readonly fullscreen: boolean }
  | {
      readonly type: 'connectPeer';
      readonly id: number;
      readonly iceServers: readonly IceServer[];
      readonly initiator: boolean;
    }
  | { readonly type: 'peerSignal'; readonly id: number; readonly signal: PeerSignal }
  | { readonly type: 'peerSend'; readonly id: number; readonly data: Uint8Array; readonly channel: ReliabilityMode }
  | { readonly type: 'closePeer'; readonly id: number }
  | { readonly type: 'openMixer' }
  | { readonly type: 'closeMixer' }
  | { readonly type: 'mixerCall'; readonly call: MixerCall };

/** Posts a message to the worker, typed so the main thread sends only what the worker reads. */
export function postToWorker(port: MessagePort, message: HostToWorkerMessage): void {
  port.postMessage(message);
}

/** Posts a message to the main thread, typed so the worker sends only what the main thread reads. */
export function postToHost(port: MessagePort, message: WorkerToHostMessage, transfer: Transferable[] = []): void {
  port.postMessage(message, transfer);
}

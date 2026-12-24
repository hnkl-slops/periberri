/**
 * The main thread's side of a game that runs in a dedicated worker with `createWorkerHal`.
 * It keeps what a worker has no access to: DOM input, the AudioContext, pointer lock, fullscreen,
 * the page title, the canvas's layout size and RTCPeerConnection.
 */

import type { AudioSink, BrowserDefaultRules, PeerConnection, PeerConnectionOptions, TextInputField, TouchArea } from '../index.ts';
import { WebInputDevice, WebNetTransport } from './index.ts';
import { WebAudioSink } from './audioSink.ts';
import { setElementFullscreen, watchPixelRatio } from './mainThread.ts';
import { WorkerSoundHost } from './workerAudio.ts';
import {
  postToWorker,
  type WorkerGameInit,
  type WorkerGameReady,
  type WorkerInputSnapshot,
  type WorkerToHostMessage,
  type WorkerWindowState,
} from './workerProtocol.ts';

/** What the main thread does when the worker asks. */
export interface WorkerGamePlatform {
  requestPointerLock(): void;
  exitPointerLock(): void;
  preventBrowserDefaults(rules: BrowserDefaultRules): void;
  setTouchAreas(areas: readonly TouchArea[]): void;
  setTextInput(field: TextInputField | null): void;
  setTitle(title: string): void;
  setFullscreen(fullscreen: boolean): void;
  connectPeer(options: PeerConnectionOptions): PeerConnection;
  readonly audio: AudioSink;
}

export interface WorkerGameConnection {
  sendInput(input: WorkerInputSnapshot): void;
  sendWindow(window: WorkerWindowState): void;
  /** Ends the sound, and closes the peer connections the worker opened and the port. */
  close(): void;
}

/**
 * Serves the requests the worker sends on `port` with `platform`, and relays the data of its peer connections.
 * Separate from `hostWorkerGame` so the message exchange runs without a DOM.
 */
export function connectWorkerGame(port: MessagePort, platform: WorkerGamePlatform): WorkerGameConnection {
  const peers = new Map<number, PeerConnection>();
  const sound = new WorkerSoundHost(port, platform.audio);

  const openPeer = (message: Extract<WorkerToHostMessage, { type: 'connectPeer' }>): void => {
    const { id } = message;
    const closed = (): void => postToWorker(port, { type: 'peerClosed', id });
    let peer: PeerConnection;
    try {
      peer = platform.connectPeer({
        iceServers: message.iceServers,
        initiator: message.initiator,
        sendSignal: (signal) => postToWorker(port, { type: 'peerSignal', id, signal }),
        onOpen: () => postToWorker(port, { type: 'peerOpen', id }),
        onMessage: (data, channel) => postToWorker(port, { type: 'peerMessage', id, data, channel }),
        onClose: () => {
          peers.delete(id);
          closed();
        },
      });
    } catch (error) {
      // RTCPeerConnection throws at once on an ICE server it cannot use; the worker learns the connection ended.
      console.warn('[periberri] the peer connection could not be opened', error);
      closed();
      return;
    }
    peers.set(id, peer);
  };

  const receive = (e: MessageEvent<WorkerToHostMessage>): void => {
    const message = e.data;
    switch (message.type) {
      case 'requestPointerLock':
        return platform.requestPointerLock();
      case 'exitPointerLock':
        return platform.exitPointerLock();
      case 'preventBrowserDefaults':
        return platform.preventBrowserDefaults(message.rules);
      case 'setTouchAreas':
        return platform.setTouchAreas(message.areas);
      case 'setTextInput':
        return platform.setTextInput(message.field);
      case 'setTitle':
        return platform.setTitle(message.title);
      case 'setFullscreen':
        return platform.setFullscreen(message.fullscreen);
      case 'connectPeer':
        return openPeer(message);
      case 'peerSignal':
        return peers.get(message.id)?.handleSignal(message.signal);
      case 'peerSend':
        return peers.get(message.id)?.send(message.data, message.channel);
      case 'closePeer':
        return peers.get(message.id)?.close();
      case 'openMixer':
        return sound.open();
      case 'closeMixer':
        return sound.close();
      case 'mixerCall':
        return sound.call(message.call);
    }
  };
  port.addEventListener('message', receive);
  port.start();

  return {
    sendInput: (input) => postToWorker(port, { type: 'input', input }),
    sendWindow: (window) => postToWorker(port, { type: 'window', window }),
    close: () => {
      port.removeEventListener('message', receive);
      for (const peer of peers.values()) peer.close();
      sound.close();
      port.close();
    },
  };
}

export interface WorkerGameHost {
  /** Stops listening to the page, closes the game's audio and peer connections, and terminates the worker. */
  destroy(): void;
}

/**
 * Starts the module script at `workerUrl` in a dedicated worker and runs it on `canvas`; the script calls `createWorkerHal`.
 * The canvas is handed to the worker, so the main thread can no longer draw to it or set its size.
 * `fullscreenElement` is what goes fullscreen: the canvas, or an element around it that keeps the canvas's shape.
 */
export function hostWorkerGame(
  canvas: HTMLCanvasElement,
  workerUrl: string | URL,
  fullscreenElement: HTMLElement = canvas,
): WorkerGameHost {
  const readWindowState = (): WorkerWindowState => ({
    size: {
      width: Math.max(1, Math.floor(canvas.clientWidth)),
      height: Math.max(1, Math.floor(canvas.clientHeight)),
      dpr: window.devicePixelRatio || 1,
    },
    hidden: document.hidden,
    fullscreen: document.fullscreenElement === fullscreenElement,
  });
  const initialWindow = readWindowState();
  canvas.width = Math.max(1, Math.round(initialWindow.size.width * initialWindow.size.dpr));
  canvas.height = Math.max(1, Math.round(initialWindow.size.height * initialWindow.size.dpr));
  const offscreen = canvas.transferControlToOffscreen();
  // `onReady` below is attached in this same task, so the worker's ready message cannot arrive before it.
  const worker = new Worker(workerUrl, { type: 'module' });
  const channel = new MessageChannel();
  const net = new WebNetTransport();
  const audio = new WebAudioSink();

  const connection = connectWorkerGame(channel.port1, {
    requestPointerLock: () => input.requestPointerLock(),
    exitPointerLock: () => input.exitPointerLock(),
    preventBrowserDefaults: (rules) => input.preventBrowserDefaults(rules),
    setTouchAreas: (areas) => input.setTouchAreas(areas),
    setTextInput: (field) => input.setTextInput(field),
    setTitle: (title) => {
      document.title = title;
    },
    setFullscreen: (fullscreen) => setElementFullscreen(fullscreenElement, fullscreen),
    connectPeer: (options) => net.connectPeer(options),
    audio,
  });

  // `input` gathers the DOM events and hands them over as soon as each arrives; the worker keeps the game's state.
  const sendInput = (): void => {
    connection.sendInput({
      events: input.getFrameEvents(),
      mouseX: input.mouseX,
      mouseY: input.mouseY,
      mouseDeltaX: input.mouseDeltaX,
      mouseDeltaY: input.mouseDeltaY,
      wheelDeltaX: input.wheelDeltaX,
      wheelDeltaY: input.wheelDeltaY,
      pointerLocked: input.pointerLocked,
      touches: input.getTouches(),
      gamepads: input.getGamepads(),
    });
    input.endFrame();
  };
  const input = new WebInputDevice(canvas, sendInput);

  // A worker can neither read gamepads nor mix, so the main thread looks after both in each of its frames. It sends the
  // gamepads while any is connected.
  let frame = 0;
  let gamepadCount = 0;
  const runFrame = (): void => {
    input.poll();
    const count = input.getGamepads().length;
    if (count > 0 || gamepadCount > 0) sendInput();
    gamepadCount = count;
    audio.endFrame();
    frame = requestAnimationFrame(runFrame);
  };
  frame = requestAnimationFrame(runFrame);

  const sendWindow = (): void => connection.sendWindow(readWindowState());
  const observer = new ResizeObserver(sendWindow);
  observer.observe(canvas);
  const stopWatchingPixelRatio = watchPixelRatio(sendWindow);
  document.addEventListener('visibilitychange', sendWindow);
  document.addEventListener('fullscreenchange', sendWindow);

  const onReady = (e: MessageEvent<WorkerGameReady | undefined>): void => {
    if (e.data?.type !== 'periberri:ready') return;
    worker.removeEventListener('message', onReady);
    const init: WorkerGameInit = {
      type: 'periberri:init',
      canvas: offscreen,
      port: channel.port2,
      window: initialWindow,
      title: document.title,
      pageUrl: document.baseURI,
    };
    worker.postMessage(init, [offscreen, channel.port2]);
  };
  worker.addEventListener('message', onReady);

  return {
    destroy(): void {
      worker.removeEventListener('message', onReady);
      cancelAnimationFrame(frame);
      observer.disconnect();
      stopWatchingPixelRatio();
      document.removeEventListener('visibilitychange', sendWindow);
      document.removeEventListener('fullscreenchange', sendWindow);
      input.destroy();
      connection.close();
      worker.terminate();
    },
  };
}

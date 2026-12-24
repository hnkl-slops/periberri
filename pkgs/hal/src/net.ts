/**
 * Network Transport HAL:
 * - Backend HTTP `fetch` & `WebSocket`
 * - Realtime `PeerChannel` (reliable-ordered & unreliable-unordered binary messaging)
 * - `createLoopbackTransportPair()` for deterministic local multiplayer testing
 */

import type { RequestInfo, RequestInit, Response } from '@periberri/fetch';

export type { RequestInit as HttpRequestInit, Response as HttpResponse };

export type WebSocketReadyState = 'connecting' | 'open' | 'closing' | 'closed';

export interface WebSocketChannel {
  readonly url: string;
  readonly readyState: WebSocketReadyState;
  send(data: Uint8Array | string): void;
  onOpen(cb: () => void): () => void;
  onMessage(cb: (data: Uint8Array | string) => void): () => void;
  onClose(cb: (code: number, reason: string) => void): () => void;
  onError(cb: (error: Error) => void): () => void;
  close(code?: number, reason?: string): void;
}

export type ReliabilityMode = 'reliable' | 'unreliable';

export interface PeerPacket {
  readonly peerId: string;
  readonly channel: ReliabilityMode;
  readonly data: Uint8Array;
}

export interface PeerChannel {
  readonly localPeerId: string;
  send(peerId: string, data: Uint8Array, channel: ReliabilityMode): void;
  broadcast(data: Uint8Array, channel: ReliabilityMode): void;
  poll(): readonly PeerPacket[];
  onPacket(cb: (packet: PeerPacket) => void): () => void;
  close(): void;
}

/** A STUN or TURN server that helps two peers find a way to each other. */
export interface IceServer {
  readonly urls: string | readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

/** What two peers tell each other, through a server both can reach, to set up a direct connection. */
export type PeerSignal =
  | { readonly sdp: { readonly type: 'offer' | 'answer' | 'pranswer' | 'rollback'; readonly sdp?: string } }
  | {
      readonly ice: {
        readonly candidate?: string;
        readonly sdpMid?: string | null;
        readonly sdpMLineIndex?: number | null;
        readonly usernameFragment?: string | null;
      };
    };

export interface PeerConnectionOptions {
  readonly iceServers: readonly IceServer[];
  /** Exactly one of the two peers starts the handshake. */
  readonly initiator: boolean;
  /** Carries a signal to the other peer, which hands it to its own `handleSignal`. */
  sendSignal(signal: PeerSignal): void;
  /** Both channels are open. */
  onOpen(): void;
  onMessage(data: Uint8Array, channel: ReliabilityMode): void;
  /** Called once, for a connection that failed as well as for one that ended. */
  onClose(): void;
}

/** A direct connection to one other peer, over the internet. */
export interface PeerConnection {
  handleSignal(signal: PeerSignal): void;
  /** Drops the data while the channel is not open. */
  send(data: Uint8Array, channel: ReliabilityMode): void;
  close(): void;
}

export interface NetTransport {
  /** `fetch` of the Fetch Standard. The README of `native/periberri-fetch` says where native games differ. */
  fetch(input: RequestInfo, init?: RequestInit): Promise<Response>;
  connectWebSocket(url: string, protocols?: string[]): WebSocketChannel;
  createPeerChannel(localPeerId: string): PeerChannel;
  connectPeer(options: PeerConnectionOptions): PeerConnection;
}

// ---------------------------------------------------------------------------
// Deterministic Loopback Transport Pair for local multiplayer tests
// ---------------------------------------------------------------------------

export interface LoopbackOptions {
  /** Simulated unreliable packet drop probability in `[0, 1]`. Reliable packets are never dropped. */
  readonly unreliableDropRate?: number;
  /** Deterministic PRNG seed used when `unreliableDropRate > 0`. */
  readonly seed?: number;
  /** Number of `step()` calls before an in-flight packet arrives. Default 0 (immediate on `flush()`/`step()`). */
  readonly latencyTicks?: number;
}

interface QueuedDelivery {
  deliverAtTick: number;
  target: LoopbackPeerChannel;
  packet: PeerPacket;
}

function nextLcg(state: number): number {
  return (Math.imul(state, 1664525) + 1013904223) >>> 0;
}

export class LoopbackPeerChannel implements PeerChannel {
  readonly localPeerId: string;
  private peer: LoopbackPeerChannel | null = null;
  private readonly inbox: PeerPacket[] = [];
  private readonly listeners = new Set<(packet: PeerPacket) => void>();
  private readonly enqueueFn: (target: LoopbackPeerChannel, packet: PeerPacket) => void;
  closed = false;

  constructor(
    localPeerId: string,
    enqueueFn: (target: LoopbackPeerChannel, packet: PeerPacket) => void,
  ) {
    this.localPeerId = localPeerId;
    this.enqueueFn = enqueueFn;
  }

  /** @internal */
  _connect(peer: LoopbackPeerChannel): void {
    this.peer = peer;
  }

  /** @internal */
  _deliver(packet: PeerPacket): void {
    if (this.closed) return;
    this.inbox.push(packet);
    for (const cb of this.listeners) {
      cb(packet);
    }
  }

  send(peerId: string, data: Uint8Array, channel: ReliabilityMode): void {
    if (this.closed) return;
    if (!this.peer || this.peer.localPeerId !== peerId) {
      throw new Error(`LoopbackPeerChannel(${this.localPeerId}): unknown peer "${peerId}"`);
    }
    this.enqueueFn(this.peer, {
      peerId: this.localPeerId,
      channel,
      data: data.slice(),
    });
  }

  broadcast(data: Uint8Array, channel: ReliabilityMode): void {
    if (this.closed || !this.peer) return;
    this.enqueueFn(this.peer, {
      peerId: this.localPeerId,
      channel,
      data: data.slice(),
    });
  }

  poll(): readonly PeerPacket[] {
    if (this.inbox.length === 0) return [];
    const out = this.inbox.slice();
    this.inbox.length = 0;
    return out;
  }

  onPacket(cb: (packet: PeerPacket) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  close(): void {
    this.closed = true;
    this.inbox.length = 0;
    this.listeners.clear();
  }
}

export interface LoopbackTransportPair {
  readonly a: LoopbackPeerChannel;
  readonly b: LoopbackPeerChannel;
  /** Advances the simulated network clock by 1 tick and delivers due packets. */
  step(): void;
  /** Delivers all queued packets immediately regardless of latency. */
  flush(): void;
}

/**
 * Creates a connected deterministic loopback pair of `PeerChannel`s for local multiplayer testing.
 */
export function createLoopbackTransportPair(
  peerAId = 'host',
  peerBId = 'client',
  options?: LoopbackOptions,
): LoopbackTransportPair {
  const dropRate = options?.unreliableDropRate ?? 0;
  const latencyTicks = options?.latencyTicks ?? 0;
  let rngState = (options?.seed ?? 0x12345678) >>> 0;
  let currentTick = 0;
  const inFlight: QueuedDelivery[] = [];

  const enqueue = (target: LoopbackPeerChannel, packet: PeerPacket): void => {
    if (packet.channel === 'unreliable' && dropRate > 0) {
      rngState = nextLcg(rngState);
      const roll = rngState / 0x100000000;
      if (roll < dropRate) {
        return;
      }
    }
    if (latencyTicks <= 0) {
      target._deliver(packet);
    } else {
      inFlight.push({
        deliverAtTick: currentTick + latencyTicks,
        target,
        packet,
      });
    }
  };

  const a = new LoopbackPeerChannel(peerAId, enqueue);
  const b = new LoopbackPeerChannel(peerBId, enqueue);
  a._connect(b);
  b._connect(a);

  return {
    a,
    b,
    step(): void {
      currentTick += 1;
      let writeIdx = 0;
      for (let i = 0; i < inFlight.length; i++) {
        const item = inFlight[i]!;
        if (item.deliverAtTick <= currentTick) {
          item.target._deliver(item.packet);
        } else {
          inFlight[writeIdx++] = item;
        }
      }
      inFlight.length = writeIdx;
    },
    flush(): void {
      for (let i = 0; i < inFlight.length; i++) {
        const item = inFlight[i]!;
        item.target._deliver(item.packet);
      }
      inFlight.length = 0;
    },
  };
}

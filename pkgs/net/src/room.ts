import type { IceServer, NetTransport, PeerChannel, PeerConnection, PeerPacket, ReliabilityMode } from '@periberri/hal';
import {
  type ClientSignal,
  ICE_PATH,
  PING,
  PING_INTERVAL_MS,
  PONG,
  ROOM_FULL,
  type ServerSignal,
  SIGNAL_PATH,
  STUN_SERVERS,
} from './signal.ts';

/** How long a guest waits for the direct connection to the host. */
const CONNECT_TIMEOUT_MS = 20_000;

/**
 * Membership of a star-shaped room of peers that are connected directly.
 * The host is connected to every guest, and a guest is connected to the host only.
 * Packets wait for `poll` only while nobody listens through `onPacket`.
 */
export interface PeerRoom extends PeerChannel {
  readonly hostPeerId: string;
  readonly isHost: boolean;
  /** Tells the host about each guest whose connection opened. */
  onPeerOpen(cb: (peerId: string) => void): () => void;
  onPeerClose(cb: (peerId: string) => void): () => void;
  /** For a guest, the connection to the host ended. For the host, the room takes no more guests. */
  onClose(cb: () => void): () => void;
}

/** `full`: the room has no place left. `signaling`: the server cannot be reached. `peer`: the host cannot be reached. */
export type JoinRoomFailure = 'full' | 'signaling' | 'peer';

export class JoinRoomError extends Error {
  readonly reason: JoinRoomFailure;

  constructor(reason: JoinRoomFailure) {
    super(`Could not join the room (${reason})`);
    this.name = 'JoinRoomError';
    this.reason = reason;
  }
}

export interface JoinRoomOptions {
  /** The origin of the signaling server, such as `https://game.example`. */
  readonly server: string;
  readonly room: string;
}

/** The servers that help the peers meet. Without TURN, peers behind the same kind of strict NAT cannot. */
async function fetchIceServers(net: NetTransport, server: string): Promise<readonly IceServer[]> {
  try {
    const response = await net.fetch(new URL(ICE_PATH, server).href);
    if (!response.ok) return STUN_SERVERS;
    return (await response.json<{ iceServers: IceServer[] }>()).iceServers;
  } catch {
    return STUN_SERVERS;
  }
}

/**
 * Joins the room, whose first member becomes its host.
 * Resolves for a guest once the connection to the host is open. Rejects with a `JoinRoomError`.
 */
export async function joinRoom(net: NetTransport, { server, room: name }: JoinRoomOptions): Promise<PeerRoom> {
  const iceServers = await fetchIceServers(net, server);
  return new Promise((resolve, reject) => {
    const url = new URL(`${SIGNAL_PATH}?room=${encodeURIComponent(name)}`, server);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = net.connectWebSocket(url.href);

    const connections = new Map<string, PeerConnection>();
    const open = new Set<string>();
    const inbox: PeerPacket[] = [];
    const packetListeners = new Set<(packet: PeerPacket) => void>();
    const openListeners = new Set<(peerId: string) => void>();
    const closeListeners = new Set<(peerId: string) => void>();
    const endListeners = new Set<() => void>();
    let localPeerId = '';
    let hostPeerId = '';
    let left = false;

    const listen = <T>(listeners: Set<T>, cb: T): (() => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    };
    const isHost = (): boolean => localPeerId === hostPeerId;
    const send = (signal: ClientSignal): void => {
      if (socket.readyState === 'open') socket.send(JSON.stringify(signal));
    };

    const leave = (): void => {
      left = true;
      clearInterval(ping);
      clearTimeout(timeout);
      socket.close();
      for (const connection of [...connections.values()]) connection.close();
    };
    const fail = (reason: JoinRoomFailure): void => {
      leave();
      reject(new JoinRoomError(reason));
    };

    const room: PeerRoom = {
      get localPeerId() {
        return localPeerId;
      },
      get hostPeerId() {
        return hostPeerId;
      },
      get isHost() {
        return isHost();
      },
      send(peerId: string, data: Uint8Array, channel: ReliabilityMode): void {
        connections.get(peerId)?.send(data, channel);
      },
      broadcast(data: Uint8Array, channel: ReliabilityMode): void {
        for (const peerId of open) connections.get(peerId)?.send(data, channel);
      },
      poll: () => inbox.splice(0),
      onPacket: (cb) => listen(packetListeners, cb),
      onPeerOpen: (cb) => listen(openListeners, cb),
      onPeerClose: (cb) => listen(closeListeners, cb),
      onClose: (cb) => listen(endListeners, cb),
      close: leave,
    };

    const connect = (id: number, initiator: boolean): PeerConnection => {
      const peerId = String(id);
      const connection = net.connectPeer({
        iceServers,
        initiator,
        sendSignal: (data) => send({ to: id, data }),
        onOpen: () => {
          open.add(peerId);
          if (isHost()) {
            for (const cb of openListeners) cb(peerId);
            return;
          }
          clearTimeout(timeout);
          resolve(room);
        },
        onMessage: (data, channel) => {
          const packet: PeerPacket = { peerId, channel, data };
          if (packetListeners.size === 0) inbox.push(packet);
          for (const cb of packetListeners) cb(packet);
        },
        onClose: () => {
          connections.delete(peerId);
          const wasOpen = open.delete(peerId);
          if (left) return;
          if (!isHost() && !wasOpen) return fail('peer');
          if (!wasOpen) return;
          for (const cb of closeListeners) cb(peerId);
          if (!isHost()) for (const cb of endListeners) cb();
        },
      });
      connections.set(peerId, connection);
      return connection;
    };

    // The host's socket is what keeps the room alive, so it must outlast idle timeouts on the way.
    const ping = setInterval(() => {
      if (socket.readyState === 'open') socket.send(PING);
    }, PING_INTERVAL_MS);
    let timeout: ReturnType<typeof setTimeout> | undefined;

    socket.onClose((code) => {
      clearInterval(ping);
      if (left) return;
      if (hostPeerId === '') return fail(code === ROOM_FULL ? 'full' : 'signaling');
      if (isHost()) for (const cb of endListeners) cb();
    });
    socket.onMessage((data) => {
      if (typeof data !== 'string' || data === PONG) return;
      const msg: ServerSignal = JSON.parse(data);
      if (msg.t === 'joined') {
        localPeerId = String(msg.id);
        hostPeerId = String(msg.hostId);
        if (isHost()) return resolve(room);
        timeout = setTimeout(() => fail('peer'), CONNECT_TIMEOUT_MS);
        // The guest always offers, so both sides never offer at once.
        connect(msg.hostId, true);
        return;
      }
      if (msg.t === 'signal') {
        const connection = connections.get(String(msg.from)) ?? (isHost() ? connect(msg.from, false) : undefined);
        connection?.handleSignal(msg.data);
        return;
      }
      connections.get(String(msg.id))?.close();
    });
  });
}

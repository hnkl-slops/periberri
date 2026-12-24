import type {
  HttpResponse,
  NetTransport,
  PeerChannel,
  PeerConnection,
  PeerConnectionOptions,
  PeerSignal,
  WebSocketChannel,
  WebSocketReadyState,
} from '@periberri/hal';
import { newRoomRecord, ROOM_FULL, roomNameIn, type RoomSocket, SignalRoom } from './signal.ts';

interface RoomEntry {
  readonly room: SignalRoom;
  readonly sockets: Map<number, RoomSocket>;
}

/** A connection of `LoopbackRooms`, which finds its other end by the name the two agree on in their handshake. */
class LoopbackPeerConnection implements PeerConnection {
  other: LoopbackPeerConnection | undefined;
  readonly options: PeerConnectionOptions;
  private readonly find: (name: string) => LoopbackPeerConnection | undefined;
  private closed = false;

  constructor(
    options: PeerConnectionOptions,
    name: string,
    find: (name: string) => LoopbackPeerConnection | undefined,
  ) {
    this.options = options;
    this.find = find;
    if (options.initiator) queueMicrotask(() => options.sendSignal({ sdp: { type: 'offer', sdp: name } }));
  }

  handleSignal(signal: PeerSignal): void {
    if (this.closed || !('sdp' in signal) || signal.sdp.sdp === undefined) return;
    const other = this.find(signal.sdp.sdp);
    if (!other || other.closed) return this.close();
    this.other = other;
    other.other = this;
    this.options.onOpen();
    other.options.onOpen();
  }

  send(data: Uint8Array, channel: 'reliable' | 'unreliable'): void {
    if (this.closed || !this.other) return;
    this.other.options.onMessage(data.slice(), channel);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.options.onClose();
    this.other?.close();
  }
}

/** Signaling rooms and direct connections within one process, for testing games that use `joinRoom`. */
export class LoopbackRooms implements NetTransport {
  /** False makes every direct connection fail, as behind strict NATs. */
  reachable = true;
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly offers = new Map<string, LoopbackPeerConnection>();

  async fetch(): Promise<HttpResponse> {
    throw new Error('LoopbackRooms serves no files');
  }

  createPeerChannel(): PeerChannel {
    throw new Error('LoopbackRooms has no mesh channel');
  }

  connectPeer(options: PeerConnectionOptions): PeerConnection {
    const name = `offer-${this.offers.size}`;
    const connection = new LoopbackPeerConnection(
      options,
      name,
      (offer) => this.offers.get(offer),
    );
    this.offers.set(name, connection);
    if (!this.reachable) queueMicrotask(() => connection.close());
    return connection;
  }

  connectWebSocket(url: string): WebSocketChannel {
    const name = roomNameIn(new URL(url));
    const messageListeners = new Set<(data: Uint8Array | string) => void>();
    const closeListeners = new Set<(code: number, reason: string) => void>();
    let state: WebSocketReadyState = 'connecting';
    let entry: RoomEntry | undefined;
    let id: number | undefined;

    const end = (code: number, reason: string): void => {
      if (state === 'closed') return;
      state = 'closed';
      if (entry && id !== undefined) {
        entry.room.leave(id);
        entry.sockets.delete(id);
      }
      for (const cb of closeListeners) cb(code, reason);
    };
    const receive = (data: string): void => {
      queueMicrotask(() => {
        for (const cb of messageListeners) cb(data);
      });
    };

    queueMicrotask(() => {
      if (state === 'closed') return;
      if (name === undefined) return end(1006, 'bad room name');
      state = 'open';
      entry = this.openEntry(name);
      const { room, sockets } = entry;
      id = room.admit();
      if (id === undefined) return end(ROOM_FULL, 'room is full');
      sockets.set(id, { id, send: (msg) => receive(typeof msg === 'string' ? msg : JSON.stringify(msg)), close: end });
      receive(JSON.stringify(room.joined(id)));
    });

    return {
      url,
      get readyState() {
        return state;
      },
      send(data) {
        if (id !== undefined) entry?.room.receive(id, data);
      },
      onOpen: () => () => {},
      onError: () => () => {},
      onMessage(cb) {
        messageListeners.add(cb);
        return () => {
          messageListeners.delete(cb);
        };
      },
      onClose(cb) {
        closeListeners.add(cb);
        return () => {
          closeListeners.delete(cb);
        };
      },
      close: (code = 1000, reason = '') => end(code, reason),
    };
  }

  private openEntry(name: string): RoomEntry {
    const known = this.rooms.get(name);
    if (known) return known;
    const sockets = new Map<number, RoomSocket>();
    const entry = { sockets, room: new SignalRoom(newRoomRecord(), () => sockets.values()) };
    this.rooms.set(name, entry);
    return entry;
  }
}

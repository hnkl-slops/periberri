import type { IceServer, PeerSignal } from '@periberri/hal';

/**
 * The protocol between the members of a room and the signaling server, and the rules the server runs a room by.
 * It uses nothing of any platform, so that every server can share it.
 */

export const SIGNAL_PATH = '/signal';
/** Answers with `{ iceServers: IceServer[] }`. */
export const ICE_PATH = '/ice';

/** Sent by a member to keep an idle signaling socket open, and answered by the server with `PONG`. */
export const PING = 'ping';
export const PONG = 'pong';
export const PING_INTERVAL_MS = 30_000;

/** Close code of a socket that the server turned away because the room is full. */
export const ROOM_FULL = 4001;

/** Cloudflare's public STUN server, used whenever the server hands out no other. */
export const STUN_SERVERS: readonly IceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478'] }];

/** Signaling server -> member. */
export type ServerSignal =
  | { t: 'joined'; id: number; hostId: number }
  | { t: 'peer-leave'; id: number }
  | { t: 'signal'; from: number; data: PeerSignal };

/** Member -> signaling server. */
export interface ClientSignal {
  to: number;
  data: PeerSignal;
}

export const MAX_MEMBERS = 8;
/** An SDP for data channels only is a few kilobytes. */
export const MAX_SIGNAL_CHARS = 16 * 1024;

const ROOM_NAME = /^[\x21-\x7e]{1,64}$/;

/** The room named by a signaling URL, or undefined for a name that is not allowed. */
export function roomNameIn(url: URL): string | undefined {
  const name = url.searchParams.get('room') ?? '';
  return ROOM_NAME.test(name) ? name : undefined;
}

/** What a room keeps between events. Ids grow forever, so a member of an ended room never matches a newer one. */
export interface RoomRecord {
  hostId: number | null;
  nextId: number;
}

export const newRoomRecord = (): RoomRecord => ({ hostId: null, nextId: 1 });

export interface RoomSocket {
  readonly id: number;
  send(msg: ServerSignal | typeof PONG): void;
  close(code: number, reason: string): void;
}

/**
 * A room over whatever sockets the server holds.
 * The first member becomes the host, and the room ends when the host leaves. A guest only talks to the host.
 * `sockets` may also list sockets of an ended room that are still closing, which the room ignores.
 */
export class SignalRoom {
  readonly record: RoomRecord;
  private readonly sockets: () => Iterable<RoomSocket>;

  constructor(record: RoomRecord, sockets: () => Iterable<RoomSocket>) {
    this.record = record;
    this.sockets = sockets;
  }

  /** Gives a newcomer an id, or returns undefined when the room is full. */
  admit(): number | undefined {
    if (this.members().length >= MAX_MEMBERS) return undefined;
    const id = this.record.nextId++;
    this.record.hostId ??= id;
    return id;
  }

  /** What the newcomer `id` is told once its socket is in the room. */
  joined(id: number): ServerSignal {
    return { t: 'joined', id, hostId: this.record.hostId ?? id };
  }

  /** Passes a handshake message on to its addressee. Anything else is dropped. */
  receive(from: number, raw: unknown): void {
    const sender = this.members().find((member) => member.id === from);
    if (!sender) return;
    if (raw === PING) return sender.send(PONG);
    const signal = parseClientSignal(raw);
    if (!signal || signal.to === from) return;
    if (from !== this.record.hostId && signal.to !== this.record.hostId) return;
    this.members()
      .find((member) => member.id === signal.to)
      ?.send({ t: 'signal', from, data: signal.data });
  }

  /** Tells the others that `id` left, and ends the room when it was the host. Leaving twice does nothing. */
  leave(id: number): void {
    const others = this.members().filter((member) => member.id !== id);
    if (others.length === this.members().length) return;
    for (const member of others) member.send({ t: 'peer-leave', id });
    if (id !== this.record.hostId) return;
    this.record.hostId = null;
    for (const member of others) member.close(1000, 'host left');
  }

  private members(): RoomSocket[] {
    const { hostId } = this.record;
    if (hostId === null) return [];
    return [...this.sockets()].filter((member) => member.id >= hostId);
  }
}

const SDP_TYPES = ['offer', 'answer', 'pranswer', 'rollback'] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isStringOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';

/** Reads a member's message, keeping only the fields of a handshake. */
export function parseClientSignal(raw: unknown): ClientSignal | undefined {
  if (typeof raw !== 'string' || raw.length > MAX_SIGNAL_CHARS) return undefined;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(msg) || typeof msg.to !== 'number' || !Number.isSafeInteger(msg.to)) return undefined;
  const data = parsePeerSignal(msg.data);
  return data && { to: msg.to, data };
}

function parsePeerSignal(data: unknown): PeerSignal | undefined {
  if (!isRecord(data)) return undefined;
  const { sdp, ice } = data;
  if (isRecord(sdp)) {
    const type = SDP_TYPES.find((known) => known === sdp.type);
    if (!type || (sdp.sdp !== undefined && typeof sdp.sdp !== 'string')) return undefined;
    return { sdp: { type, sdp: sdp.sdp } };
  }
  if (!isRecord(ice) || typeof ice.candidate !== 'string') return undefined;
  const { candidate, sdpMid = null, sdpMLineIndex = null, usernameFragment = null } = ice;
  if (!isStringOrNull(sdpMid) || !isStringOrNull(usernameFragment)) return undefined;
  if (sdpMLineIndex !== null && (typeof sdpMLineIndex !== 'number' || !Number.isSafeInteger(sdpMLineIndex))) return undefined;
  return { ice: { candidate, sdpMid, sdpMLineIndex, usernameFragment } };
}

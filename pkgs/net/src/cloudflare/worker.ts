import type { IceServer } from '@periberri/hal';
import { DurableObject } from 'cloudflare:workers';
import {
  ICE_PATH,
  newRoomRecord,
  PING,
  PONG,
  ROOM_FULL,
  type RoomRecord,
  roomNameIn,
  type RoomSocket,
  SIGNAL_PATH,
  SignalRoom,
  STUN_SERVERS,
} from '../signal.ts';

/**
 * A Cloudflare Worker that serves the signaling of `joinRoom` beside the static files of a game.
 * A game names this file as `main` in its wrangler configuration, and binds `ROOMS` to `RoomObject`.
 */
interface Env {
  ROOMS: DurableObjectNamespace<RoomObject>;
  /** The TURN key of Cloudflare Realtime. Without both, players get STUN only. */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

/** Long enough for one evening of play. A leaked credential stops working after this. */
const TURN_TTL_S = 6 * 60 * 60;
const RECORD_KEY = 'record';

/** Mints short-lived TURN credentials, so that the TURN key itself never leaves the Worker. */
async function createIceServers(env: Env): Promise<readonly IceServer[]> {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return STUN_SERVERS;
  const response = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TURN_TTL_S }),
    },
  );
  if (!response.ok) return STUN_SERVERS;
  const body: { iceServers: IceServer[] } = await response.json();
  return body.iceServers;
}

/** Whether a request comes from a page this Worker serves, which keeps other sites from using the relay. */
const isSameOrigin = (origin: string, host: string): boolean => URL.parse(origin)?.host === host;

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    // Browsers leave out Origin only on same-origin GETs, and always send it with a WebSocket handshake.
    const origin = request.headers.get('Origin');
    if (origin !== null && !isSameOrigin(origin, url.host)) return new Response('Forbidden', { status: 403 });
    if (url.pathname === ICE_PATH) {
      return Response.json({ iceServers: await createIceServers(env) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (url.pathname !== SIGNAL_PATH) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    if (origin === null) return new Response('Forbidden', { status: 403 });
    const roomName = roomNameIn(url);
    if (roomName === undefined) return new Response('Bad room name', { status: 400 });
    return env.ROOMS.getByName(roomName).fetch(request);
  },
} satisfies ExportedHandler<Env>;

/**
 * One signaling room. It hibernates between handshakes, so every event rebuilds the room
 * from the accepted sockets, whose attachment is the member id, and from the stored record.
 */
export class RoomObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keepalive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  override async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    const room = this.loadRoom();
    const id = room.admit();
    if (id === undefined) {
      server.accept();
      server.close(ROOM_FULL, 'room is full');
      return new Response(null, { status: 101, webSocket: client });
    }
    this.saveRoom(room);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(id);
    server.send(JSON.stringify(room.joined(id)));
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    this.loadRoom().receive(ws.deserializeAttachment() as number, message);
  }

  override webSocketClose(ws: WebSocket): void {
    this.leave(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.leave(ws);
  }

  private leave(ws: WebSocket): void {
    const room = this.loadRoom();
    room.leave(ws.deserializeAttachment() as number);
    // The record outlives the room. Sockets of an ended room can still be closing, and their ids must not come back.
    this.saveRoom(room);
  }

  private loadRoom(): SignalRoom {
    const record = this.ctx.storage.kv.get<RoomRecord>(RECORD_KEY) ?? newRoomRecord();
    return new SignalRoom(record, () => this.ctx.getWebSockets().map(toRoomSocket));
  }

  private saveRoom(room: SignalRoom): void {
    this.ctx.storage.kv.put(RECORD_KEY, room.record);
  }
}

const toRoomSocket = (ws: WebSocket): RoomSocket => ({
  id: ws.deserializeAttachment() as number,
  send: (msg) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  },
  close: (code, reason) => ws.close(code, reason),
});

# `@periberri/net`

Binary encoding for saves and snapshots, and rooms of peers that play together. `@periberri/core` uses the encoding for `.psav` saves and `PSNP` snapshots. The connections themselves come from `NetTransport` in `@periberri/hal`.

## Architecture

- **Single-table bidirectional fields (`Field<T>`)**: Each schema definition generates `write`, `read`, and a canonical `shape` string from a single source of truth so encoder and decoder layouts cannot drift.
- **Little-endian wire ABI**: Reusable `Writer` and bounds-checked `Reader` over `DataView` / `Uint8Array`. `viewBytes()` returns a view without copying, and `take()` returns a copy.
- **Versioned envelope (`packEnvelope` / `unpackEnvelope`)**: 20-byte header (`magic`, `version`, `flags`, `shapeHash`, `payloadLength`, `crc32`) checked when the envelope is read. The CRC covers the header and the payload.

## Key Exports

- **Primitives**: `u8`, `u16`, `u32`, `i32`, `f32`, `f64`, `bool`, `str`, `vec2`, `vec3`, `bytes`
- **Combinators**: `structOf`, `arrayOf`, `optionalOf`, `nullableOf`, `enumOf`, `recordOf`, `constantOf`
- **Codec & Hashing**: `Writer`, `Reader`, `encodeField`, `decodeField`, `computeShapeHash`, `crc32`, `fnv1a32`
- **Envelopes**: `packEnvelope`, `unpackEnvelope`, `packFieldEnvelope`, `unpackFieldEnvelope`, `EnvelopeError`, `ENVELOPE_MAGIC`, `PSAV_MAGIC`, `PSNP_MAGIC`

- **Rooms**: `joinRoom`, `PeerRoom`, `JoinRoomError`, `SignalRoom`, `LoopbackRooms`

## Rooms

`joinRoom(hal.net, { server, room })` joins the room of that name. The first member is its host. The host is connected to every guest, and a guest to the host only.

```ts
const room = await joinRoom(hal.net, { server: location.origin, room: 'lobby-1' });
room.onPacket(({ peerId, channel, data }) => {});
if (room.isHost) room.onPeerOpen((peerId) => room.send(peerId, welcome, 'reliable'));
else room.onClose(() => {}); // The host is gone
```

- The members find each other through a signaling server at `server`. `src/cloudflare/worker.ts` is one, a Cloudflare Worker with a Durable Object per room. `examples/05-urban-deathmatch/wrangler.jsonc` shows how a game uses it.
- `SignalRoom` holds the rules of such a server, for running one elsewhere. A room has 8 places.
- `LoopbackRooms` stands in for `hal.net` in tests, and needs no server.
- The peers connect over WebRTC, so only the Web HAL can join a room.

## Usage

```ts
import {
  structOf,
  i32,
  vec3,
  enumOf,
  packFieldEnvelope,
  unpackFieldEnvelope,
} from '@periberri/net';

const PlayerSnap = structOf({
  id: i32,
  pos: vec3,
  state: enumOf(['idle', 'move', 'attack'] as const),
});

const packet = packFieldEnvelope(PlayerSnap, {
  id: 1,
  pos: [10, 0, -4],
  state: 'move',
});

const decoded = unpackFieldEnvelope(PlayerSnap, packet);
```

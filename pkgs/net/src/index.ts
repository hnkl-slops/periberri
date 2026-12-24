export {
  CODEC_FORMAT_VERSION,
  Reader,
  Writer,
  arrayOf,
  bool,
  bytes,
  constantOf,
  decodeField,
  encodeField,
  enumOf,
  f32,
  f64,
  i32,
  nullableOf,
  optionalOf,
  recordOf,
  str,
  structOf,
  u16,
  u32,
  u8,
  vec2,
  vec3,
  type Field,
  type Fields,
  type Vec2Tuple,
  type Vec3Tuple,
} from './codec.ts';

export { computeShapeHash, crc32, crc32Update, fnv1a32 } from './crc32.ts';

export {
  ENVELOPE_HEADER_BYTES,
  ENVELOPE_MAGIC,
  EnvelopeError,
  PSAV_MAGIC,
  PSNP_MAGIC,
  makeMagic,
  packEnvelope,
  packFieldEnvelope,
  unpackEnvelope,
  unpackFieldEnvelope,
  type EnvelopeErrorCode,
  type PackEnvelopeOptions,
  type UnpackEnvelopeExpectations,
  type UnpackedEnvelope,
} from './envelope.ts';

export { LoopbackRooms } from './loopbackRooms.ts';

export { JoinRoomError, joinRoom, type JoinRoomFailure, type JoinRoomOptions, type PeerRoom } from './room.ts';

export {
  MAX_MEMBERS,
  SignalRoom,
  newRoomRecord,
  parseClientSignal,
  roomNameIn,
  type ClientSignal,
  type RoomRecord,
  type RoomSocket,
  type ServerSignal,
} from './signal.ts';

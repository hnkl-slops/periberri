# `periberri-net`

Dual-channel realtime packet transport (`ReliableOrdered` + `UnreliableUnordered`), `PLNT` datagram framing, in-memory loopback pair, and non-blocking UDP socket transport.

Packets are not encrypted or authenticated, and large payloads are not split. Each endpoint talks to one peer.

## Protocol & Invariants

- **`PLNT` Wire Header (20 bytes, little-endian)**:
  - `magic ("PLNT")`, `version (1)`, `channel (0 = ReliableOrdered, 1 = UnreliableUnordered, 2 = AckOnly)`, `payload_len (u16)`, `seq (u32)`, `ack (u32)`, `ack_bits (u32)`.
- **`ReliableOrdered`**:
  - Buffers out-of-order arrivals in a reorder map and delivers strictly in sequence order (`1, 2, 3, ...`).
  - Drops duplicates, acknowledges the highest sequence received plus the 32 before it (`ack`, `ack_bits`), and retransmits unacked packets after `rto_ms`.
- **`UnreliableUnordered`**:
  - Drops stale game snapshots with `seq <= highest_unreliable_recv_seq` (`stats.unreliable_stale_dropped`).
- **Transports**: `LoopbackEndpoint::pair()` (with deterministic reorder/drop test hooks) and non-blocking `UdpTransport`.

## Rust 2024 C-ABI Exports

- `periberri_net_create_loopback_pair(out_a, out_b) -> i32`
- `periberri_net_create_udp(bind_addr_ptr, bind_addr_len, peer_addr_ptr, peer_addr_len) -> u32`
- `periberri_net_send(handle, channel, now_ms, data_ptr, data_len) -> i32`
- `periberri_net_poll(handle, now_ms) -> i32`
- `periberri_net_recv(handle, channel, out_buf, out_cap) -> i64`
- `periberri_net_destroy(handle) -> i32`

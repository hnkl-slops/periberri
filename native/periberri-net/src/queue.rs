//! Dual-channel packet queue (`ReliableOrdered` with seq/ack reassembly & retransmission,
//! and `UnreliableUnordered` with stale-sequence drop for game snapshots).

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use crate::framing::{decode_frame, encode_frame, ChannelKind, FrameError};

#[derive(Debug, Clone)]
struct PendingReliable {
    payload: Vec<u8>,
    last_sent_ms: u64,
    retransmit_count: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SessionStats {
    pub reliable_sent: u64,
    pub reliable_received: u64,
    pub reliable_retransmits: u64,
    pub reliable_duplicates_dropped: u64,
    pub unreliable_sent: u64,
    pub unreliable_received: u64,
    pub unreliable_stale_dropped: u64,
    pub malformed_dropped: u64,
}

/// Pure-logic dual-channel packet session decoupled from the underlying socket/loopback wire.
pub struct DualChannelSession {
    next_reliable_send_seq: u32,
    next_unreliable_send_seq: u32,
    unacked_reliable: BTreeMap<u32, PendingReliable>,

    next_expected_reliable_seq: u32,
    highest_received_reliable_seq: u32,
    received_reliable_history: BTreeSet<u32>,
    reliable_reorder_buf: BTreeMap<u32, Vec<u8>>,
    ready_reliable: VecDeque<Vec<u8>>,

    highest_unreliable_recv_seq: u32,
    ready_unreliable: VecDeque<Vec<u8>>,

    ack_dirty: bool,
    stats: SessionStats,
}

impl Default for DualChannelSession {
    fn default() -> Self {
        Self::new()
    }
}

impl DualChannelSession {
    pub fn new() -> Self {
        Self {
            next_reliable_send_seq: 1,
            next_unreliable_send_seq: 1,
            unacked_reliable: BTreeMap::new(),
            next_expected_reliable_seq: 1,
            highest_received_reliable_seq: 0,
            received_reliable_history: BTreeSet::new(),
            reliable_reorder_buf: BTreeMap::new(),
            ready_reliable: VecDeque::new(),
            highest_unreliable_recv_seq: 0,
            ready_unreliable: VecDeque::new(),
            ack_dirty: false,
            stats: SessionStats::default(),
        }
    }

    pub fn stats(&self) -> SessionStats {
        self.stats
    }

    pub fn unacked_count(&self) -> usize {
        self.unacked_reliable.len()
    }

    pub fn ack_dirty(&self) -> bool {
        self.ack_dirty
    }

    fn current_ack_state(&self) -> (u32, u32) {
        let ack = self.highest_received_reliable_seq;
        let mut bits = 0u32;
        if ack > 0 {
            for offset in 1..=32u32 {
                if let Some(seq) = ack.checked_sub(offset) {
                    if seq > 0 && self.received_reliable_history.contains(&seq) {
                        bits |= 1u32 << (offset - 1);
                    }
                }
            }
        }
        (ack, bits)
    }

    /// Encodes and records a `ReliableOrdered` packet for transmission.
    pub fn send_reliable(&mut self, payload: &[u8], now_ms: u64) -> Result<Vec<u8>, FrameError> {
        let seq = self.next_reliable_send_seq;
        self.next_reliable_send_seq = self.next_reliable_send_seq.wrapping_add(1).max(1);
        let (ack, ack_bits) = self.current_ack_state();
        let frame = encode_frame(ChannelKind::ReliableOrdered, seq, ack, ack_bits, payload)?;
        self.unacked_reliable.insert(
            seq,
            PendingReliable {
                payload: payload.to_vec(),
                last_sent_ms: now_ms,
                retransmit_count: 0,
            },
        );
        self.ack_dirty = false;
        self.stats.reliable_sent += 1;
        Ok(frame)
    }

    /// Encodes an `UnreliableUnordered` packet (e.g. game state snapshot).
    pub fn send_unreliable(&mut self, payload: &[u8]) -> Result<Vec<u8>, FrameError> {
        let seq = self.next_unreliable_send_seq;
        self.next_unreliable_send_seq = self.next_unreliable_send_seq.wrapping_add(1).max(1);
        let (ack, ack_bits) = self.current_ack_state();
        let frame = encode_frame(ChannelKind::UnreliableUnordered, seq, ack, ack_bits, payload)?;
        self.ack_dirty = false;
        self.stats.unreliable_sent += 1;
        Ok(frame)
    }

    /// Produces a standalone `AckOnly` datagram if reliable packets were received since last send.
    pub fn take_ack_frame(&mut self) -> Option<Vec<u8>> {
        if !self.ack_dirty {
            return None;
        }
        let (ack, ack_bits) = self.current_ack_state();
        self.ack_dirty = false;
        encode_frame(ChannelKind::AckOnly, 0, ack, ack_bits, &[]).ok()
    }

    /// Collects any unacknowledged reliable packets whose age exceeds `rto_ms`.
    pub fn collect_retransmits(&mut self, now_ms: u64, rto_ms: u64) -> Vec<Vec<u8>> {
        let (ack, ack_bits) = self.current_ack_state();
        let mut out = Vec::new();
        for (&seq, pending) in self.unacked_reliable.iter_mut() {
            if now_ms.saturating_sub(pending.last_sent_ms) >= rto_ms {
                if let Ok(frame) = encode_frame(
                    ChannelKind::ReliableOrdered,
                    seq,
                    ack,
                    ack_bits,
                    &pending.payload,
                ) {
                    pending.last_sent_ms = now_ms;
                    pending.retransmit_count += 1;
                    self.stats.reliable_retransmits += 1;
                    out.push(frame);
                }
            }
        }
        out
    }

    /// Processes a received raw `PLNT` datagram.
    pub fn on_datagram_received(&mut self, datagram: &[u8]) -> Result<(), FrameError> {
        let (header, payload) = match decode_frame(datagram) {
            Ok(parsed) => parsed,
            Err(err) => {
                self.stats.malformed_dropped += 1;
                return Err(err);
            }
        };

        // Process selective acknowledgements carried on every packet
        self.process_acks(header.ack, header.ack_bits);

        match header.channel {
            ChannelKind::ReliableOrdered => {
                self.ack_dirty = true;
                let seq = header.seq;
                if seq == 0 {
                    self.stats.malformed_dropped += 1;
                    return Ok(());
                }

                // Track received seq for selective ack bitfield
                if seq > self.highest_received_reliable_seq {
                    self.highest_received_reliable_seq = seq;
                }
                self.received_reliable_history.insert(seq);
                // Keep history window bounded around highest received seq
                if self.highest_received_reliable_seq > 128 {
                    let cutoff = self.highest_received_reliable_seq - 128;
                    self.received_reliable_history.retain(|&s| s >= cutoff);
                }

                if seq < self.next_expected_reliable_seq
                    || self.reliable_reorder_buf.contains_key(&seq)
                {
                    self.stats.reliable_duplicates_dropped += 1;
                    return Ok(());
                }

                self.reliable_reorder_buf.insert(seq, payload.to_vec());
                while let Some(ordered_payload) = self
                    .reliable_reorder_buf
                    .remove(&self.next_expected_reliable_seq)
                {
                    self.ready_reliable.push_back(ordered_payload);
                    self.next_expected_reliable_seq =
                        self.next_expected_reliable_seq.wrapping_add(1).max(1);
                    self.stats.reliable_received += 1;
                }
            }
            ChannelKind::UnreliableUnordered => {
                let seq = header.seq;
                if seq <= self.highest_unreliable_recv_seq {
                    self.stats.unreliable_stale_dropped += 1;
                    return Ok(());
                }
                self.highest_unreliable_recv_seq = seq;
                self.ready_unreliable.push_back(payload.to_vec());
                self.stats.unreliable_received += 1;
            }
            ChannelKind::AckOnly => {}
        }

        Ok(())
    }

    fn process_acks(&mut self, ack: u32, ack_bits: u32) {
        if ack == 0 {
            return;
        }
        self.unacked_reliable.remove(&ack);
        for offset in 1..=32u32 {
            if (ack_bits & (1u32 << (offset - 1))) != 0 {
                if let Some(seq) = ack.checked_sub(offset) {
                    if seq > 0 {
                        self.unacked_reliable.remove(&seq);
                    }
                }
            }
        }
    }

    pub fn recv_reliable(&mut self) -> Option<Vec<u8>> {
        self.ready_reliable.pop_front()
    }

    pub fn recv_unreliable(&mut self) -> Option<Vec<u8>> {
        self.ready_unreliable.pop_front()
    }
}

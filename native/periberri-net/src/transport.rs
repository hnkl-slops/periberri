//! In-memory loopback pair and non-blocking UDP socket transport using `PLNT` framing.

use std::collections::VecDeque;
use std::io;
use std::net::{SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex};

use crate::framing::FrameError;
use crate::queue::{DualChannelSession, SessionStats};

pub const DEFAULT_RTO_MS: u64 = 150;

/// One side of an in-memory loopback transport pair.
pub struct LoopbackEndpoint {
    tx: Arc<Mutex<VecDeque<Vec<u8>>>>,
    rx: Arc<Mutex<VecDeque<Vec<u8>>>>,
    session: DualChannelSession,
    rto_ms: u64,
}

impl LoopbackEndpoint {
    /// Creates a connected `(endpoint_a, endpoint_b)` loopback pair.
    pub fn pair() -> (Self, Self) {
        let a_to_b = Arc::new(Mutex::new(VecDeque::new()));
        let b_to_a = Arc::new(Mutex::new(VecDeque::new()));
        let a = Self {
            tx: Arc::clone(&a_to_b),
            rx: Arc::clone(&b_to_a),
            session: DualChannelSession::new(),
            rto_ms: DEFAULT_RTO_MS,
        };
        let b = Self {
            tx: b_to_a,
            rx: a_to_b,
            session: DualChannelSession::new(),
            rto_ms: DEFAULT_RTO_MS,
        };
        (a, b)
    }

    pub fn set_rto_ms(&mut self, rto_ms: u64) {
        self.rto_ms = rto_ms.max(1);
    }

    pub fn send_reliable(&mut self, payload: &[u8], now_ms: u64) -> Result<(), FrameError> {
        let frame = self.session.send_reliable(payload, now_ms)?;
        if let Ok(mut q) = self.tx.lock() {
            q.push_back(frame);
        }
        Ok(())
    }

    pub fn send_unreliable(&mut self, payload: &[u8]) -> Result<(), FrameError> {
        let frame = self.session.send_unreliable(payload)?;
        if let Ok(mut q) = self.tx.lock() {
            q.push_back(frame);
        }
        Ok(())
    }

    /// Reorders the outgoing wire queue (useful for deterministic out-of-order testing).
    pub fn reverse_pending_outgoing(&self) {
        if let Ok(mut q) = self.tx.lock() {
            let mut items: Vec<Vec<u8>> = q.drain(..).collect();
            items.reverse();
            q.extend(items);
        }
    }

    /// Drops the oldest pending outgoing wire datagram (simulates packet loss).
    pub fn drop_oldest_outgoing(&self) -> bool {
        if let Ok(mut q) = self.tx.lock() {
            q.pop_front().is_some()
        } else {
            false
        }
    }

    /// Polls incoming wire datagrams, flushes acks, and emits retransmits if RTO elapsed.
    pub fn poll(&mut self, now_ms: u64) -> usize {
        let incoming: Vec<Vec<u8>> = match self.rx.lock() {
            Ok(mut q) => q.drain(..).collect(),
            Err(_) => Vec::new(),
        };
        let count = incoming.len();
        for datagram in incoming {
            let _ = self.session.on_datagram_received(&datagram);
        }

        let retransmits = self.session.collect_retransmits(now_ms, self.rto_ms);
        let ack_frame = self.session.take_ack_frame();

        if let Ok(mut q) = self.tx.lock() {
            for frame in retransmits {
                q.push_back(frame);
            }
            if let Some(ack) = ack_frame {
                q.push_back(ack);
            }
        }
        count
    }

    pub fn recv_reliable(&mut self) -> Option<Vec<u8>> {
        self.session.recv_reliable()
    }

    pub fn recv_unreliable(&mut self) -> Option<Vec<u8>> {
        self.session.recv_unreliable()
    }

    pub fn stats(&self) -> SessionStats {
        self.session.stats()
    }

    pub fn unacked_count(&self) -> usize {
        self.session.unacked_count()
    }
}

/// Non-blocking UDP socket transport carrying `PLNT` dual-channel datagrams.
pub struct UdpTransport {
    socket: UdpSocket,
    peer: SocketAddr,
    session: DualChannelSession,
    rto_ms: u64,
    recv_buf: Vec<u8>,
}

impl UdpTransport {
    pub fn bind(bind_addr: &str, peer_addr: &str) -> io::Result<Self> {
        let socket = UdpSocket::bind(bind_addr)?;
        socket.set_nonblocking(true)?;
        let peer: SocketAddr = peer_addr
            .parse()
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
        Ok(Self {
            socket,
            peer,
            session: DualChannelSession::new(),
            rto_ms: DEFAULT_RTO_MS,
            recv_buf: vec![0u8; 65_535],
        })
    }

    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }

    pub fn set_peer(&mut self, peer: SocketAddr) {
        self.peer = peer;
    }

    pub fn send_reliable(&mut self, payload: &[u8], now_ms: u64) -> io::Result<()> {
        let frame = self
            .session
            .send_reliable(payload, now_ms)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
        self.socket.send_to(&frame, self.peer)?;
        Ok(())
    }

    pub fn send_unreliable(&mut self, payload: &[u8]) -> io::Result<()> {
        let frame = self
            .session
            .send_unreliable(payload)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
        self.socket.send_to(&frame, self.peer)?;
        Ok(())
    }

    /// Non-blocking poll draining all pending UDP datagrams, flushing acks & retransmits.
    pub fn poll(&mut self, now_ms: u64) -> io::Result<usize> {
        let mut received = 0usize;
        loop {
            match self.socket.recv_from(&mut self.recv_buf) {
                Ok((len, _src)) => {
                    let _ = self.session.on_datagram_received(&self.recv_buf[..len]);
                    received += 1;
                }
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                Err(err) => return Err(err),
            }
        }

        for frame in self.session.collect_retransmits(now_ms, self.rto_ms) {
            let _ = self.socket.send_to(&frame, self.peer);
        }
        if let Some(ack) = self.session.take_ack_frame() {
            let _ = self.socket.send_to(&ack, self.peer);
        }

        Ok(received)
    }

    pub fn recv_reliable(&mut self) -> Option<Vec<u8>> {
        self.session.recv_reliable()
    }

    pub fn recv_unreliable(&mut self) -> Option<Vec<u8>> {
        self.session.recv_unreliable()
    }

    pub fn stats(&self) -> SessionStats {
        self.session.stats()
    }
}

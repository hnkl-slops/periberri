//! `periberri-net`: Dual-channel (`ReliableOrdered` + `UnreliableUnordered`) packet transport,
//! `PLNT` datagram framing, in-memory loopback pair, and non-blocking UDP socket transport.

pub mod ffi;
pub mod framing;
pub mod queue;
pub mod transport;

pub use framing::{
    decode_frame, encode_frame, ChannelKind, FrameError, PacketHeader, PLNT_HEADER_SIZE,
    PLNT_MAGIC, PLNT_VERSION,
};
pub use queue::{DualChannelSession, SessionStats};
pub use transport::{LoopbackEndpoint, UdpTransport, DEFAULT_RTO_MS};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffi::*;

    #[test]
    fn plnt_frame_encode_decode_roundtrip() {
        let frame = encode_frame(ChannelKind::ReliableOrdered, 42, 40, 0b1011, b"hello").unwrap();
        assert_eq!(&frame[0..4], b"PLNT");
        assert_eq!(frame.len(), PLNT_HEADER_SIZE + 5);

        let (hdr, payload) = decode_frame(&frame).unwrap();
        assert_eq!(hdr.version, PLNT_VERSION);
        assert_eq!(hdr.channel, ChannelKind::ReliableOrdered);
        assert_eq!(hdr.seq, 42);
        assert_eq!(hdr.ack, 40);
        assert_eq!(hdr.ack_bits, 0b1011);
        assert_eq!(payload, b"hello");
    }

    #[test]
    fn reliable_ordered_reassembly_and_loss_retransmit() {
        let (mut a, mut b) = LoopbackEndpoint::pair();
        a.set_rto_ms(100);

        a.send_reliable(b"msg1", 0).unwrap();
        a.send_reliable(b"msg2", 10).unwrap();
        a.send_reliable(b"msg3", 20).unwrap();

        // Reverse wire order: msg3, msg2, msg1 arrive out of order -> must deliver in order!
        a.reverse_pending_outgoing();
        b.poll(30);
        assert_eq!(b.recv_reliable().unwrap(), b"msg1");
        assert_eq!(b.recv_reliable().unwrap(), b"msg2");
        assert_eq!(b.recv_reliable().unwrap(), b"msg3");
        assert_eq!(b.recv_reliable(), None);

        // Ack travels back to `a`
        a.poll(40);
        assert_eq!(a.unacked_count(), 0);

        // Now simulate packet loss of msg4 while msg5 arrives
        a.send_reliable(b"msg4", 100).unwrap();
        a.drop_oldest_outgoing(); // drop msg4!
        a.send_reliable(b"msg5", 110).unwrap();

        b.poll(120);
        // msg5 must be buffered waiting for msg4
        assert_eq!(b.recv_reliable(), None);

        // After RTO (100ms), `a` retransmits msg4
        a.poll(250);
        assert_eq!(a.stats().reliable_retransmits, 1);

        // `b` receives retransmitted msg4 and immediately releases msg4 then msg5 in order!
        b.poll(260);
        assert_eq!(b.recv_reliable().unwrap(), b"msg4");
        assert_eq!(b.recv_reliable().unwrap(), b"msg5");
        assert_eq!(b.recv_reliable(), None);
    }

    #[test]
    fn unreliable_channel_drops_stale_snapshots() {
        let (mut a, mut b) = LoopbackEndpoint::pair();
        a.send_unreliable(b"snap_1").unwrap();
        a.send_unreliable(b"snap_2").unwrap();
        a.send_unreliable(b"snap_3").unwrap();

        // Reverse order: snap_3 arrives first, then stale snap_2 & snap_1 must be dropped!
        a.reverse_pending_outgoing();
        b.poll(10);

        assert_eq!(b.recv_unreliable().unwrap(), b"snap_3");
        assert_eq!(b.recv_unreliable(), None);
        assert_eq!(b.stats().unreliable_received, 1);
        assert_eq!(b.stats().unreliable_stale_dropped, 2);
    }

    #[test]
    fn ffi_loopback_roundtrip() {
        let mut a = 0u32;
        let mut b = 0u32;
        unsafe {
            assert_eq!(periberri_net_create_loopback_pair(&mut a, &mut b), 0);
            assert_ne!(a, 0);
            assert_ne!(b, 0);

            let msg = b"SYNC_PACKET";
            assert_eq!(
                periberri_net_send(a, ChannelKind::ReliableOrdered as u8, 10, msg.as_ptr(), msg.len()),
                0
            );
            assert_eq!(periberri_net_poll(b, 20), 1);

            let mut buf = [0u8; 32];
            let n = periberri_net_recv(b, ChannelKind::ReliableOrdered as u8, buf.as_mut_ptr(), buf.len());
            assert_eq!(n as usize, msg.len());
            assert_eq!(&buf[..msg.len()], msg);

            assert_eq!(periberri_net_destroy(a), 0);
            assert_eq!(periberri_net_destroy(b), 0);
        }
    }
}

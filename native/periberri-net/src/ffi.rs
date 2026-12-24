//! C-ABI exports for `periberri-net`.

use std::collections::HashMap;
use std::slice;
use std::sync::{Mutex, OnceLock};

use crate::framing::ChannelKind;
use crate::transport::{LoopbackEndpoint, UdpTransport};

enum NetEndpoint {
    Loopback(LoopbackEndpoint),
    Udp(UdpTransport),
}

struct NetRegistry {
    next_id: u32,
    endpoints: HashMap<u32, NetEndpoint>,
}

impl NetRegistry {
    fn new() -> Self {
        Self {
            next_id: 1,
            endpoints: HashMap::new(),
        }
    }

    fn insert(&mut self, ep: NetEndpoint) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        self.endpoints.insert(id, ep);
        id
    }
}

fn registry() -> &'static Mutex<NetRegistry> {
    static REGISTRY: OnceLock<Mutex<NetRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(NetRegistry::new()))
}

/// Creates a connected in-memory loopback pair and writes their handles into `out_a` and `out_b`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_net_create_loopback_pair(
    out_a: *mut u32,
    out_b: *mut u32,
) -> i32 {
    if out_a.is_null() || out_b.is_null() {
        return -1;
    }
    let (a, b) = LoopbackEndpoint::pair();
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let id_a = guard.insert(NetEndpoint::Loopback(a));
    let id_b = guard.insert(NetEndpoint::Loopback(b));
    unsafe {
        *out_a = id_a;
        *out_b = id_b;
    }
    0
}

/// Binds a non-blocking UDP transport endpoint. Returns handle (`0` on error).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_net_create_udp(
    bind_addr_ptr: *const u8,
    bind_addr_len: usize,
    peer_addr_ptr: *const u8,
    peer_addr_len: usize,
) -> u32 {
    if bind_addr_ptr.is_null()
        || bind_addr_len == 0
        || peer_addr_ptr.is_null()
        || peer_addr_len == 0
    {
        return 0;
    }
    let Ok(bind_addr) = std::str::from_utf8(unsafe { slice::from_raw_parts(bind_addr_ptr, bind_addr_len) }) else {
        return 0;
    };
    let Ok(peer_addr) = std::str::from_utf8(unsafe { slice::from_raw_parts(peer_addr_ptr, peer_addr_len) }) else {
        return 0;
    };
    let Ok(udp) = UdpTransport::bind(bind_addr, peer_addr) else {
        return 0;
    };
    match registry().lock() {
        Ok(mut guard) => guard.insert(NetEndpoint::Udp(udp)),
        Err(_) => 0,
    }
}

/// Sends a payload on `channel` (`0 = ReliableOrdered`, `1 = UnreliableUnordered`).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_net_send(
    handle: u32,
    channel: u8,
    now_ms: u64,
    data_ptr: *const u8,
    data_len: usize,
) -> i32 {
    if data_len > 0 && data_ptr.is_null() {
        return -1;
    }
    let Some(ch) = ChannelKind::from_u8(channel) else {
        return -1;
    };
    let payload = if data_len == 0 {
        &[]
    } else {
        unsafe { slice::from_raw_parts(data_ptr, data_len) }
    };
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(ep) = guard.endpoints.get_mut(&handle) else {
        return -1;
    };
    let res = match (ep, ch) {
        (NetEndpoint::Loopback(lp), ChannelKind::ReliableOrdered) => {
            lp.send_reliable(payload, now_ms).is_ok()
        }
        (NetEndpoint::Loopback(lp), ChannelKind::UnreliableUnordered) => {
            lp.send_unreliable(payload).is_ok()
        }
        (NetEndpoint::Udp(udp), ChannelKind::ReliableOrdered) => {
            udp.send_reliable(payload, now_ms).is_ok()
        }
        (NetEndpoint::Udp(udp), ChannelKind::UnreliableUnordered) => {
            udp.send_unreliable(payload).is_ok()
        }
        _ => false,
    };
    if res { 0 } else { -2 }
}

/// Polls incoming datagrams and flushes acknowledgements / retransmissions.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_net_poll(handle: u32, now_ms: u64) -> i32 {
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(ep) = guard.endpoints.get_mut(&handle) else {
        return -1;
    };
    match ep {
        NetEndpoint::Loopback(lp) => lp.poll(now_ms) as i32,
        NetEndpoint::Udp(udp) => udp.poll(now_ms).map(|n| n as i32).unwrap_or(-2),
    }
}

/// Pops the next ready message on `channel` (`0` = ReliableOrdered, `1` = UnreliableUnordered).
/// Returns `0` if queue is empty, `> 0` bytes copied, `-3` if `out_cap` is too small, `< 0` on error.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_net_recv(
    handle: u32,
    channel: u8,
    out_buf: *mut u8,
    out_cap: usize,
) -> i64 {
    if out_buf.is_null() {
        return -1;
    }
    let Some(ch) = ChannelKind::from_u8(channel) else {
        return -1;
    };
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(ep) = guard.endpoints.get_mut(&handle) else {
        return -1;
    };
    let msg = match (ep, ch) {
        (NetEndpoint::Loopback(lp), ChannelKind::ReliableOrdered) => lp.recv_reliable(),
        (NetEndpoint::Loopback(lp), ChannelKind::UnreliableUnordered) => lp.recv_unreliable(),
        (NetEndpoint::Udp(udp), ChannelKind::ReliableOrdered) => udp.recv_reliable(),
        (NetEndpoint::Udp(udp), ChannelKind::UnreliableUnordered) => udp.recv_unreliable(),
        _ => return -1,
    };
    let Some(bytes) = msg else {
        return 0;
    };
    if bytes.len() > out_cap {
        return -3;
    }
    let dst = unsafe { slice::from_raw_parts_mut(out_buf, bytes.len()) };
    dst.copy_from_slice(&bytes);
    bytes.len() as i64
}

/// Destroys a transport endpoint handle. Returns `0` on success.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_net_destroy(handle: u32) -> i32 {
    match registry().lock() {
        Ok(mut guard) => {
            if guard.endpoints.remove(&handle).is_some() {
                0
            } else {
                -1
            }
        }
        Err(_) => -1,
    }
}

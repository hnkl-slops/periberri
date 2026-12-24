//! `PLNT` wire datagram framing for `periberri-net`.

use std::fmt;

/// Wire magic bytes (`PLNT`).
pub const PLNT_MAGIC: [u8; 4] = *b"PLNT";
/// Wire protocol version.
pub const PLNT_VERSION: u8 = 1;
/// Size of the fixed `PLNT` header in bytes.
pub const PLNT_HEADER_SIZE: usize = 20;

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChannelKind {
    ReliableOrdered = 0,
    UnreliableUnordered = 1,
    AckOnly = 2,
}

impl ChannelKind {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::ReliableOrdered),
            1 => Some(Self::UnreliableUnordered),
            2 => Some(Self::AckOnly),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PacketHeader {
    pub version: u8,
    pub channel: ChannelKind,
    pub payload_len: u16,
    pub seq: u32,
    pub ack: u32,
    pub ack_bits: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameError {
    TooShort,
    InvalidMagic([u8; 4]),
    UnsupportedVersion(u8),
    InvalidChannel(u8),
    PayloadTooLarge(usize),
    LengthMismatch { declared: usize, actual: usize },
}

impl fmt::Display for FrameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FrameError::TooShort => write!(f, "PLNT datagram shorter than header"),
            FrameError::InvalidMagic(m) => write!(f, "invalid PLNT magic: {:?}", m),
            FrameError::UnsupportedVersion(v) => write!(f, "unsupported PLNT version: {}", v),
            FrameError::InvalidChannel(c) => write!(f, "invalid PLNT channel: {}", c),
            FrameError::PayloadTooLarge(n) => write!(f, "payload {} exceeds 65535 bytes", n),
            FrameError::LengthMismatch { declared, actual } => write!(
                f,
                "PLNT declared payload {} bytes, got {}",
                declared, actual
            ),
        }
    }
}

impl std::error::Error for FrameError {}

/// Encodes a `PLNT` datagram frame.
pub fn encode_frame(
    channel: ChannelKind,
    seq: u32,
    ack: u32,
    ack_bits: u32,
    payload: &[u8],
) -> Result<Vec<u8>, FrameError> {
    if payload.len() > u16::MAX as usize {
        return Err(FrameError::PayloadTooLarge(payload.len()));
    }
    let mut out = Vec::with_capacity(PLNT_HEADER_SIZE + payload.len());
    out.extend_from_slice(&PLNT_MAGIC);
    out.push(PLNT_VERSION);
    out.push(channel as u8);
    out.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    out.extend_from_slice(&seq.to_le_bytes());
    out.extend_from_slice(&ack.to_le_bytes());
    out.extend_from_slice(&ack_bits.to_le_bytes());
    out.extend_from_slice(payload);
    Ok(out)
}

/// Decodes a `PLNT` datagram frame, returning its header and borrowed payload slice.
pub fn decode_frame(datagram: &[u8]) -> Result<(PacketHeader, &[u8]), FrameError> {
    if datagram.len() < PLNT_HEADER_SIZE {
        return Err(FrameError::TooShort);
    }
    let magic = [datagram[0], datagram[1], datagram[2], datagram[3]];
    if magic != PLNT_MAGIC {
        return Err(FrameError::InvalidMagic(magic));
    }
    let version = datagram[4];
    if version != PLNT_VERSION {
        return Err(FrameError::UnsupportedVersion(version));
    }
    let channel = ChannelKind::from_u8(datagram[5]).ok_or(FrameError::InvalidChannel(datagram[5]))?;
    let payload_len = u16::from_le_bytes([datagram[6], datagram[7]]);
    let seq = u32::from_le_bytes(datagram[8..12].try_into().unwrap());
    let ack = u32::from_le_bytes(datagram[12..16].try_into().unwrap());
    let ack_bits = u32::from_le_bytes(datagram[16..20].try_into().unwrap());

    let actual_payload = &datagram[PLNT_HEADER_SIZE..];
    if actual_payload.len() != payload_len as usize {
        return Err(FrameError::LengthMismatch {
            declared: payload_len as usize,
            actual: actual_payload.len(),
        });
    }

    Ok((
        PacketHeader {
            version,
            channel,
            payload_len,
            seq,
            ack,
            ack_bits,
        },
        actual_payload,
    ))
}

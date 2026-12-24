//! Binary `.pak` (`PLPK` v1) archive builder, static/embedded reader, and file-backed random-access reader.

use std::fmt;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Mutex;

use crate::atomic::atomic_write_file;
use crate::chacha20::{chacha20_xor, derive_entry_nonce};

/// `.pak` magic bytes (`PLPK`).
pub const PAK_MAGIC: [u8; 4] = *b"PLPK";
/// `.pak` format version 1.
pub const PAK_VERSION: u16 = 1;
/// Size of the `.pak` header in bytes.
pub const PAK_HEADER_SIZE: usize = 32;
/// Size of a single `.pak` directory entry in bytes.
pub const PAK_ENTRY_SIZE: usize = 32;

/// Archive-level flag indicating entries may be encrypted with ChaCha20.
pub const PAK_FLAG_ENCRYPTED: u16 = 1 << 0;
/// Entry-level flag indicating payload is encrypted with ChaCha20.
pub const ENTRY_FLAG_ENCRYPTED: u16 = 1 << 0;
/// Entry-level flag indicating payload is compressed.
pub const ENTRY_FLAG_COMPRESSED: u16 = 1 << 1;

pub const FNV1A_64_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
pub const FNV1A_64_PRIME: u64 = 0x0000_0100_0000_01b3;

/// Computes the canonical FNV-1a 64-bit `AssetId` hash for a UTF-8 asset path.
#[inline]
pub fn hash_asset_id(path: &str) -> u64 {
    hash_asset_id_bytes(path.as_bytes())
}

/// Computes the canonical FNV-1a 64-bit `AssetId` hash for raw bytes.
#[inline]
pub fn hash_asset_id_bytes(bytes: &[u8]) -> u64 {
    let mut hash = FNV1A_64_OFFSET_BASIS;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(FNV1A_64_PRIME);
    }
    hash
}

/// Standard asset kind tags for `.pak` directory entries.
#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssetKind {
    Raw = 0,
    Texture = 1,
    Mesh = 2,
    Font = 3,
    Audio = 4,
    Level = 5,
    Dialogue = 6,
    Nav = 8,
    Script = 9,
    Custom = 255,
}

/// 32-byte `.pak` header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PakHeader {
    pub magic: [u8; 4],
    pub version: u16,
    pub flags: u16,
    pub entry_count: u32,
    pub directory_offset: u32,
    pub nonce: [u8; 12],
    pub reserved: u32,
}

impl PakHeader {
    pub fn to_bytes(&self) -> [u8; PAK_HEADER_SIZE] {
        let mut buf = [0u8; PAK_HEADER_SIZE];
        buf[0..4].copy_from_slice(&self.magic);
        buf[4..6].copy_from_slice(&self.version.to_le_bytes());
        buf[6..8].copy_from_slice(&self.flags.to_le_bytes());
        buf[8..12].copy_from_slice(&self.entry_count.to_le_bytes());
        buf[12..16].copy_from_slice(&self.directory_offset.to_le_bytes());
        buf[16..28].copy_from_slice(&self.nonce);
        buf[28..32].copy_from_slice(&self.reserved.to_le_bytes());
        buf
    }

    pub fn from_bytes(buf: &[u8]) -> Result<Self, PakError> {
        if buf.len() < PAK_HEADER_SIZE {
            return Err(PakError::Truncated("header"));
        }
        let magic = [buf[0], buf[1], buf[2], buf[3]];
        if magic != PAK_MAGIC {
            return Err(PakError::InvalidMagic(magic));
        }
        let version = u16::from_le_bytes([buf[4], buf[5]]);
        if version != PAK_VERSION {
            return Err(PakError::UnsupportedVersion(version));
        }
        let flags = u16::from_le_bytes([buf[6], buf[7]]);
        let entry_count = u32::from_le_bytes([buf[8], buf[9], buf[10], buf[11]]);
        let directory_offset = u32::from_le_bytes([buf[12], buf[13], buf[14], buf[15]]);
        let mut nonce = [0u8; 12];
        nonce.copy_from_slice(&buf[16..28]);
        let reserved = u32::from_le_bytes([buf[28], buf[29], buf[30], buf[31]]);

        Ok(Self {
            magic,
            version,
            flags,
            entry_count,
            directory_offset,
            nonce,
            reserved,
        })
    }
}

/// Exact 32-byte `.pak` directory entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(C)]
pub struct PakEntry {
    pub id: u64,
    pub offset: u32,
    pub size: u32,
    pub kind: u16,
    pub flags: u16,
    pub uncompressed_size: u32,
    pub reserved: u64,
}

impl PakEntry {
    pub fn to_bytes(&self) -> [u8; PAK_ENTRY_SIZE] {
        let mut buf = [0u8; PAK_ENTRY_SIZE];
        buf[0..8].copy_from_slice(&self.id.to_le_bytes());
        buf[8..12].copy_from_slice(&self.offset.to_le_bytes());
        buf[12..16].copy_from_slice(&self.size.to_le_bytes());
        buf[16..18].copy_from_slice(&self.kind.to_le_bytes());
        buf[18..20].copy_from_slice(&self.flags.to_le_bytes());
        buf[20..24].copy_from_slice(&self.uncompressed_size.to_le_bytes());
        buf[24..32].copy_from_slice(&self.reserved.to_le_bytes());
        buf
    }

    pub fn from_bytes(buf: &[u8]) -> Result<Self, PakError> {
        if buf.len() < PAK_ENTRY_SIZE {
            return Err(PakError::Truncated("directory entry"));
        }
        Ok(Self {
            id: u64::from_le_bytes(buf[0..8].try_into().unwrap()),
            offset: u32::from_le_bytes(buf[8..12].try_into().unwrap()),
            size: u32::from_le_bytes(buf[12..16].try_into().unwrap()),
            kind: u16::from_le_bytes([buf[16], buf[17]]),
            flags: u16::from_le_bytes([buf[18], buf[19]]),
            uncompressed_size: u32::from_le_bytes(buf[20..24].try_into().unwrap()),
            reserved: u64::from_le_bytes(buf[24..32].try_into().unwrap()),
        })
    }

    #[inline]
    pub fn is_encrypted(&self) -> bool {
        (self.flags & ENTRY_FLAG_ENCRYPTED) != 0
    }
}

/// Errors returned by `.pak` parsing and asset reads.
#[derive(Debug)]
pub enum PakError {
    InvalidMagic([u8; 4]),
    UnsupportedVersion(u16),
    Truncated(&'static str),
    OutOfBounds { offset: u64, size: u64, archive_len: u64 },
    AssetNotFound(u64),
    MissingDecryptionKey,
    Io(io::Error),
}

impl fmt::Display for PakError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PakError::InvalidMagic(m) => write!(f, "invalid PLPK magic: {:?}", m),
            PakError::UnsupportedVersion(v) => write!(f, "unsupported PLPK version: {}", v),
            PakError::Truncated(what) => write!(f, "truncated PLPK {}", what),
            PakError::OutOfBounds {
                offset,
                size,
                archive_len,
            } => write!(
                f,
                "entry range {}..{} exceeds archive length {}",
                offset,
                offset.saturating_add(*size),
                archive_len
            ),
            PakError::AssetNotFound(id) => write!(f, "asset id 0x{:016x} not found", id),
            PakError::MissingDecryptionKey => write!(f, "encrypted asset requires 32-byte key"),
            PakError::Io(err) => write!(f, "I/O error: {}", err),
        }
    }
}

impl std::error::Error for PakError {}

impl From<io::Error> for PakError {
    fn from(value: io::Error) -> Self {
        PakError::Io(value)
    }
}

struct PendingEntry {
    id: u64,
    kind: u16,
    flags: u16,
    uncompressed_size: u32,
    reserved: u64,
    payload: Vec<u8>,
}

/// Builds a binary `.pak` (`PLPK` v1) archive, with optional ChaCha20 per-entry encryption.
pub struct PakBuilder {
    encryption: Option<([u8; 32], [u8; 12])>,
    entries: Vec<PendingEntry>,
}

impl Default for PakBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl PakBuilder {
    pub fn new() -> Self {
        Self {
            encryption: None,
            entries: Vec::new(),
        }
    }

    /// Enables ChaCha20 encryption for all entries added to this `.pak`.
    pub fn with_encryption(mut self, key: [u8; 32], base_nonce: [u8; 12]) -> Self {
        self.encryption = Some((key, base_nonce));
        self
    }

    /// Adds a raw asset by explicit 64-bit `id`.
    pub fn add_entry(&mut self, id: u64, kind: u16, data: &[u8]) -> &mut Self {
        self.add_entry_with_meta(id, kind, 0, data.len() as u32, 0, data)
    }

    /// Adds a raw asset by hashing its logical `path` with FNV-1a 64-bit (`hash_asset_id`).
    pub fn add_path(&mut self, path: &str, kind: u16, data: &[u8]) -> u64 {
        let id = hash_asset_id(path);
        self.add_entry(id, kind, data);
        id
    }

    /// Adds an asset with explicit flags, uncompressed size, and reserved metadata.
    pub fn add_entry_with_meta(
        &mut self,
        id: u64,
        kind: u16,
        flags: u16,
        uncompressed_size: u32,
        reserved: u64,
        data: &[u8],
    ) -> &mut Self {
        self.entries.push(PendingEntry {
            id,
            kind,
            flags,
            uncompressed_size,
            reserved,
            payload: data.to_vec(),
        });
        self
    }

    /// Serializes the archive into a contiguous byte buffer.
    /// Directory entries are sorted by `id` for O(log N) binary search at runtime.
    pub fn build(&self) -> Vec<u8> {
        let mut sorted_indices: Vec<usize> = (0..self.entries.len()).collect();
        sorted_indices.sort_by_key(|&idx| self.entries[idx].id);

        let entry_count = sorted_indices.len();
        let directory_offset = PAK_HEADER_SIZE;
        let data_start = directory_offset + entry_count * PAK_ENTRY_SIZE;

        let total_payload: usize = self.entries.iter().map(|e| e.payload.len()).sum();
        let mut out = Vec::with_capacity(data_start + total_payload);

        let (archive_flags, base_nonce) = match self.encryption {
            Some((_, nonce)) => (PAK_FLAG_ENCRYPTED, nonce),
            None => (0u16, [0u8; 12]),
        };

        let header = PakHeader {
            magic: PAK_MAGIC,
            version: PAK_VERSION,
            flags: archive_flags,
            entry_count: entry_count as u32,
            directory_offset: directory_offset as u32,
            nonce: base_nonce,
            reserved: 0,
        };
        out.extend_from_slice(&header.to_bytes());

        // Write directory table
        let mut current_offset = data_start as u32;
        for &idx in &sorted_indices {
            let pending = &self.entries[idx];
            let mut flags = pending.flags;
            if self.encryption.is_some() {
                flags |= ENTRY_FLAG_ENCRYPTED;
            }
            let entry = PakEntry {
                id: pending.id,
                offset: current_offset,
                size: pending.payload.len() as u32,
                kind: pending.kind,
                flags,
                uncompressed_size: pending.uncompressed_size,
                reserved: pending.reserved,
            };
            out.extend_from_slice(&entry.to_bytes());
            current_offset = current_offset.wrapping_add(pending.payload.len() as u32);
        }

        // Write payloads (encrypting per-entry when enabled)
        for &idx in &sorted_indices {
            let pending = &self.entries[idx];
            let mut payload = pending.payload.clone();
            if let Some((key, nonce)) = self.encryption {
                let entry_nonce = derive_entry_nonce(&nonce, pending.id);
                chacha20_xor(&key, &entry_nonce, 1, &mut payload);
            }
            out.extend_from_slice(&payload);
        }

        out
    }

    /// Builds and atomically writes the `.pak` archive to `path`.
    pub fn write_to_file(&self, path: impl AsRef<Path>) -> io::Result<()> {
        let bytes = self.build();
        atomic_write_file(path, &bytes)
    }
}

enum PakBacking {
    Static(&'static [u8]),
    Owned(Vec<u8>),
    File { file: Mutex<File>, len: u64 },
}

/// Runtime `.pak` archive reader supporting static embedded bytes, owned buffers,
/// and random-access file-backed archives.
pub struct PakReader {
    header: PakHeader,
    entries: Vec<PakEntry>,
    key: Option<[u8; 32]>,
    backing: PakBacking,
}

impl PakReader {
    /// Mounts a zero-copy statically embedded `.pak` slice (e.g., from `include_bytes!`).
    pub fn from_static_bytes(bytes: &'static [u8], key: Option<[u8; 32]>) -> Result<Self, PakError> {
        let (header, entries) = parse_header_and_directory_from_slice(bytes)?;
        Ok(Self {
            header,
            entries,
            key,
            backing: PakBacking::Static(bytes),
        })
    }

    /// Mounts an owned in-memory `.pak` buffer.
    pub fn from_owned_bytes(bytes: Vec<u8>, key: Option<[u8; 32]>) -> Result<Self, PakError> {
        let (header, entries) = parse_header_and_directory_from_slice(&bytes)?;
        Ok(Self {
            header,
            entries,
            key,
            backing: PakBacking::Owned(bytes),
        })
    }

    /// Opens a file-backed `.pak` archive for random-access asset reads.
    pub fn open_file(path: impl AsRef<Path>, key: Option<[u8; 32]>) -> Result<Self, PakError> {
        let mut file = File::open(path)?;
        let len = file.metadata()?.len();
        if len < PAK_HEADER_SIZE as u64 {
            return Err(PakError::Truncated("header"));
        }

        let mut header_buf = [0u8; PAK_HEADER_SIZE];
        file.read_exact(&mut header_buf)?;
        let header = PakHeader::from_bytes(&header_buf)?;

        let dir_offset = header.directory_offset as u64;
        let dir_bytes_len = (header.entry_count as u64)
            .checked_mul(PAK_ENTRY_SIZE as u64)
            .ok_or(PakError::Truncated("directory"))?;
        if dir_offset.saturating_add(dir_bytes_len) > len {
            return Err(PakError::Truncated("directory"));
        }

        file.seek(SeekFrom::Start(dir_offset))?;
        let mut dir_buf = vec![0u8; dir_bytes_len as usize];
        file.read_exact(&mut dir_buf)?;

        let mut entries = Vec::with_capacity(header.entry_count as usize);
        for chunk in dir_buf.chunks_exact(PAK_ENTRY_SIZE) {
            let entry = PakEntry::from_bytes(chunk)?;
            let end = (entry.offset as u64).saturating_add(entry.size as u64);
            if end > len {
                return Err(PakError::OutOfBounds {
                    offset: entry.offset as u64,
                    size: entry.size as u64,
                    archive_len: len,
                });
            }
            entries.push(entry);
        }
        entries.sort_by_key(|e| e.id);

        Ok(Self {
            header,
            entries,
            key,
            backing: PakBacking::File {
                file: Mutex::new(file),
                len,
            },
        })
    }

    pub fn header(&self) -> &PakHeader {
        &self.header
    }

    pub fn entry_count(&self) -> usize {
        self.entries.len()
    }

    pub fn entries(&self) -> &[PakEntry] {
        &self.entries
    }

    pub fn is_encrypted(&self) -> bool {
        (self.header.flags & PAK_FLAG_ENCRYPTED) != 0
    }

    /// Looks up a directory entry by 64-bit `AssetId` in O(log N) time.
    pub fn find_entry(&self, id: u64) -> Option<&PakEntry> {
        self.entries
            .binary_search_by_key(&id, |e| e.id)
            .ok()
            .map(|idx| &self.entries[idx])
    }

    /// Reads and decrypts (if encrypted) an asset payload by `AssetId`.
    pub fn read_asset(&self, id: u64) -> Result<Vec<u8>, PakError> {
        let mut out = Vec::new();
        self.read_asset_into(id, &mut out)?;
        Ok(out)
    }

    /// Reads and decrypts an asset payload into `out` (clearing `out` first), returning byte length.
    pub fn read_asset_into(&self, id: u64, out: &mut Vec<u8>) -> Result<usize, PakError> {
        let entry = *self.find_entry(id).ok_or(PakError::AssetNotFound(id))?;
        let offset = entry.offset as usize;
        let size = entry.size as usize;

        out.clear();
        out.resize(size, 0);

        match &self.backing {
            PakBacking::Static(bytes) => {
                let end = offset.checked_add(size).ok_or(PakError::OutOfBounds {
                    offset: entry.offset as u64,
                    size: entry.size as u64,
                    archive_len: bytes.len() as u64,
                })?;
                if end > bytes.len() {
                    return Err(PakError::OutOfBounds {
                        offset: entry.offset as u64,
                        size: entry.size as u64,
                        archive_len: bytes.len() as u64,
                    });
                }
                out.copy_from_slice(&bytes[offset..end]);
            }
            PakBacking::Owned(bytes) => {
                let end = offset.checked_add(size).ok_or(PakError::OutOfBounds {
                    offset: entry.offset as u64,
                    size: entry.size as u64,
                    archive_len: bytes.len() as u64,
                })?;
                if end > bytes.len() {
                    return Err(PakError::OutOfBounds {
                        offset: entry.offset as u64,
                        size: entry.size as u64,
                        archive_len: bytes.len() as u64,
                    });
                }
                out.copy_from_slice(&bytes[offset..end]);
            }
            PakBacking::File { file, len } => {
                let end = (entry.offset as u64).saturating_add(entry.size as u64);
                if end > *len {
                    return Err(PakError::OutOfBounds {
                        offset: entry.offset as u64,
                        size: entry.size as u64,
                        archive_len: *len,
                    });
                }
                let mut guard = file.lock().map_err(|_| {
                    io::Error::new(io::ErrorKind::Other, "pak file mutex poisoned")
                })?;
                guard.seek(SeekFrom::Start(entry.offset as u64))?;
                guard.read_exact(out)?;
            }
        }

        if entry.is_encrypted() {
            let key = self.key.ok_or(PakError::MissingDecryptionKey)?;
            let entry_nonce = derive_entry_nonce(&self.header.nonce, entry.id);
            chacha20_xor(&key, &entry_nonce, 1, out);
        }

        Ok(size)
    }

    /// Convenience lookup by logical path (hashes path via FNV-1a 64-bit).
    pub fn read_asset_by_path(&self, path: &str) -> Result<Vec<u8>, PakError> {
        self.read_asset(hash_asset_id(path))
    }
}

fn parse_header_and_directory_from_slice(bytes: &[u8]) -> Result<(PakHeader, Vec<PakEntry>), PakError> {
    let header = PakHeader::from_bytes(bytes)?;
    let dir_offset = header.directory_offset as usize;
    let dir_len = (header.entry_count as usize)
        .checked_mul(PAK_ENTRY_SIZE)
        .ok_or(PakError::Truncated("directory"))?;
    let dir_end = dir_offset
        .checked_add(dir_len)
        .ok_or(PakError::Truncated("directory"))?;
    if dir_end > bytes.len() {
        return Err(PakError::Truncated("directory"));
    }

    let mut entries = Vec::with_capacity(header.entry_count as usize);
    for chunk in bytes[dir_offset..dir_end].chunks_exact(PAK_ENTRY_SIZE) {
        let entry = PakEntry::from_bytes(chunk)?;
        let end = (entry.offset as u64).saturating_add(entry.size as u64);
        if end > bytes.len() as u64 {
            return Err(PakError::OutOfBounds {
                offset: entry.offset as u64,
                size: entry.size as u64,
                archive_len: bytes.len() as u64,
            });
        }
        entries.push(entry);
    }
    entries.sort_by_key(|e| e.id);
    Ok((header, entries))
}

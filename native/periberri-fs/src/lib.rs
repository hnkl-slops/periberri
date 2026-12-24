//! `periberri-fs`: Native filesystem, RFC 8439 ChaCha20 cipher, `.pak` (`PLPK` v1) archive
//! builder/reader, and crash-safe atomic save persistence.

pub mod atomic;
pub mod chacha20;
pub mod ffi;
pub mod pak;

pub use atomic::{atomic_write_file, read_save_file};
pub use chacha20::{chacha20_block, chacha20_xor, derive_entry_nonce};
pub use pak::{
    hash_asset_id, hash_asset_id_bytes, AssetKind, PakBuilder, PakEntry, PakError, PakHeader,
    PakReader, ENTRY_FLAG_COMPRESSED, ENTRY_FLAG_ENCRYPTED, FNV1A_64_OFFSET_BASIS, FNV1A_64_PRIME,
    PAK_ENTRY_SIZE, PAK_FLAG_ENCRYPTED, PAK_HEADER_SIZE, PAK_MAGIC, PAK_VERSION,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffi::*;

    #[test]
    fn rfc8439_section_2_3_2_block_vector() {
        let key: [u8; 32] = [
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d,
            0x0e, 0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b,
            0x1c, 0x1d, 0x1e, 0x1f,
        ];
        let nonce: [u8; 12] = [
            0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x4a, 0x00, 0x00, 0x00, 0x00,
        ];
        let block = chacha20_block(&key, &nonce, 1);
        let expected: [u8; 64] = [
            0x10, 0xf1, 0xe7, 0xe4, 0xd1, 0x3b, 0x59, 0x15, 0x50, 0x0f, 0xdd, 0x1f, 0xa3, 0x20,
            0x71, 0xc4, 0xc7, 0xd1, 0xf4, 0xc7, 0x33, 0xc0, 0x68, 0x03, 0x04, 0x22, 0xaa, 0x9a,
            0xc3, 0xd4, 0x6c, 0x4e, 0xd2, 0x82, 0x64, 0x46, 0x07, 0x9f, 0xaa, 0x09, 0x14, 0xc2,
            0xd7, 0x05, 0xd9, 0x8b, 0x02, 0xa2, 0xb5, 0x12, 0x9c, 0xd1, 0xde, 0x16, 0x4e, 0xb9,
            0xcb, 0xd0, 0x83, 0xe8, 0xa2, 0x50, 0x3c, 0x4e,
        ];
        assert_eq!(block, expected);
    }

    #[test]
    fn rfc8439_section_2_4_2_encryption_vector() {
        let key: [u8; 32] = [
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d,
            0x0e, 0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b,
            0x1c, 0x1d, 0x1e, 0x1f,
        ];
        let nonce: [u8; 12] = [
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x4a, 0x00, 0x00, 0x00, 0x00,
        ];
        let plaintext = b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";
        let expected_ciphertext: [u8; 114] = [
            0x6e, 0x2e, 0x35, 0x9a, 0x25, 0x68, 0xf9, 0x80, 0x41, 0xba, 0x07, 0x28, 0xdd, 0x0d,
            0x69, 0x81, 0xe9, 0x7e, 0x7a, 0xec, 0x1d, 0x43, 0x60, 0xc2, 0x0a, 0x27, 0xaf, 0xcc,
            0xfd, 0x9f, 0xae, 0x0b, 0xf9, 0x1b, 0x65, 0xc5, 0x52, 0x47, 0x33, 0xab, 0x8f, 0x59,
            0x3d, 0xab, 0xcd, 0x62, 0xb3, 0x57, 0x16, 0x39, 0xd6, 0x24, 0xe6, 0x51, 0x52, 0xab,
            0x8f, 0x53, 0x0c, 0x35, 0x9f, 0x08, 0x61, 0xd8, 0x07, 0xca, 0x0d, 0xbf, 0x50, 0x0d,
            0x6a, 0x61, 0x56, 0xa3, 0x8e, 0x08, 0x8a, 0x22, 0xb6, 0x5e, 0x52, 0xbc, 0x51, 0x4d,
            0x16, 0xcc, 0xf8, 0x06, 0x81, 0x8c, 0xe9, 0x1a, 0xb7, 0x79, 0x37, 0x36, 0x5a, 0xf9,
            0x0b, 0xbf, 0x74, 0xa3, 0x5b, 0xe6, 0xb4, 0x0b, 0x8e, 0xed, 0xf2, 0x78, 0x5e, 0x42,
            0x87, 0x4d,
        ];

        let mut data = plaintext.to_vec();
        chacha20_xor(&key, &nonce, 1, &mut data);
        assert_eq!(data.as_slice(), &expected_ciphertext);

        // Symmetric decryption
        chacha20_xor(&key, &nonce, 1, &mut data);
        assert_eq!(data.as_slice(), plaintext);
    }

    #[test]
    fn fnv1a_64_matches_reference_vectors() {
        assert_eq!(hash_asset_id(""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(hash_asset_id("a"), 0xaf63_dc4c_8601_ec8c);
        assert_eq!(hash_asset_id("foobar"), 0x8594_4171_f739_67e8);
    }

    #[test]
    fn pak_entry_is_exactly_32_bytes() {
        assert_eq!(std::mem::size_of::<PakEntry>(), 32);
        assert_eq!(PAK_ENTRY_SIZE, 32);
        assert_eq!(PAK_HEADER_SIZE, 32);
    }

    #[test]
    fn pak_encrypted_roundtrip_static_and_file() {
        let key = [0x5Au8; 32];
        let nonce = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC];
        let mut builder = PakBuilder::new().with_encryption(key, nonce);
        let id_script = builder.add_path("scenarios/ch01.pbc", AssetKind::Dialogue as u16, b"PBC_BYTECODE_V1");
        let id_tex = builder.add_path("images/alice.tex", AssetKind::Texture as u16, &[0xDE, 0xAD, 0xBE, 0xEF, 0x01, 0x02]);

        let raw_pak = builder.build();
        // Verify plaintext does not appear in encrypted archive
        assert!(!raw_pak.windows(15).any(|w| w == b"PBC_BYTECODE_V1"));

        // Leak a small test buffer to test true zero-copy `from_static_bytes`
        let static_slice: &'static [u8] = Box::leak(raw_pak.clone().into_boxed_slice());
        let static_reader = PakReader::from_static_bytes(static_slice, Some(key)).unwrap();
        assert!(static_reader.is_encrypted());
        assert_eq!(static_reader.entry_count(), 2);
        assert_eq!(static_reader.read_asset(id_script).unwrap(), b"PBC_BYTECODE_V1");
        assert_eq!(static_reader.read_asset(id_tex).unwrap(), &[0xDE, 0xAD, 0xBE, 0xEF, 0x01, 0x02]);
        assert_eq!(static_reader.read_asset_by_path("scenarios/ch01.pbc").unwrap(), b"PBC_BYTECODE_V1");

        // Missing key returns MissingDecryptionKey
        let no_key_reader = PakReader::from_static_bytes(static_slice, None).unwrap();
        assert!(matches!(no_key_reader.read_asset(id_script), Err(PakError::MissingDecryptionKey)));

        // File-backed random-access roundtrip
        let tmp_dir = std::env::temp_dir().join(format!("periberri_fs_test_{}", std::process::id()));
        let pak_path = tmp_dir.join("boot.pak");
        builder.write_to_file(&pak_path).unwrap();

        let file_reader = PakReader::open_file(&pak_path, Some(key)).unwrap();
        assert_eq!(file_reader.read_asset(id_script).unwrap(), b"PBC_BYTECODE_V1");
        assert_eq!(file_reader.read_asset(id_tex).unwrap(), &[0xDE, 0xAD, 0xBE, 0xEF, 0x01, 0x02]);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn atomic_save_and_ffi_roundtrip() {
        let tmp_dir = std::env::temp_dir().join(format!("periberri_fs_ffi_{}", std::process::id()));
        let save_path = tmp_dir.join("saves/slot_001.psav");
        let path_str = save_path.to_string_lossy().to_string();

        let payload_v1 = b"PERIBERRI_SAVE_V1_DATA";
        let payload_v2 = b"PERIBERRI_SAVE_V2_UPDATED_CONTENT";

        unsafe {
            assert_eq!(
                periberri_fs_save_write(
                    path_str.as_ptr(),
                    path_str.len(),
                    payload_v1.as_ptr(),
                    payload_v1.len()
                ),
                0
            );
            // Overwrite atomically
            assert_eq!(
                periberri_fs_save_write(
                    path_str.as_ptr(),
                    path_str.len(),
                    payload_v2.as_ptr(),
                    payload_v2.len()
                ),
                0
            );

            // Query size with null buffer
            let req_size = periberri_fs_save_read(
                path_str.as_ptr(),
                path_str.len(),
                std::ptr::null_mut(),
                0,
            );
            assert_eq!(req_size as usize, payload_v2.len());

            // Read into buffer
            let mut out = vec![0u8; 64];
            let read_len = periberri_fs_save_read(
                path_str.as_ptr(),
                path_str.len(),
                out.as_mut_ptr(),
                out.len(),
            );
            assert_eq!(read_len as usize, payload_v2.len());
            assert_eq!(&out[..payload_v2.len()], payload_v2);

            // Embedded pak FFI mount & read
            let mut builder = PakBuilder::new();
            let asset_id = builder.add_path("audio/bgm.qoa", AssetKind::Audio as u16, b"QOA_FRAME");
            let pak_bytes = builder.build();
            let handle = periberri_fs_mount_embedded(pak_bytes.as_ptr(), pak_bytes.len(), std::ptr::null());
            assert_ne!(handle, 0);
            assert_eq!(periberri_fs_asset_size(handle, asset_id), 9);

            let mut asset_out = [0u8; 16];
            let n = periberri_fs_read_asset(handle, asset_id, asset_out.as_mut_ptr(), asset_out.len());
            assert_eq!(n, 9);
            assert_eq!(&asset_out[..9], b"QOA_FRAME");
            assert_eq!(periberri_fs_unmount(handle), 0);
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}

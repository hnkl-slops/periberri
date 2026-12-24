//! Pure-Rust RFC 8439 ChaCha20 stream cipher matching `@periberri/builder` and `@periberri/asset`.

/// RFC 8439 ChaCha20 constant words ("expand 32-byte k").
const CHACHA20_CONSTANTS: [u32; 4] = [0x6170_7865, 0x3320_646e, 0x7962_2d32, 0x6b20_6574];

#[inline]
fn quarter_round(state: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(16);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(12);

    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(8);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(7);
}

#[inline]
fn read_u32_le(bytes: &[u8]) -> u32 {
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

/// Computes a single 64-byte RFC 8439 ChaCha20 keystream block.
pub fn chacha20_block(key: &[u8; 32], nonce: &[u8; 12], counter: u32) -> [u8; 64] {
    let mut initial = [0u32; 16];
    initial[0..4].copy_from_slice(&CHACHA20_CONSTANTS);
    for i in 0..8 {
        initial[4 + i] = read_u32_le(&key[i * 4..i * 4 + 4]);
    }
    initial[12] = counter;
    initial[13] = read_u32_le(&nonce[0..4]);
    initial[14] = read_u32_le(&nonce[4..8]);
    initial[15] = read_u32_le(&nonce[8..12]);

    let mut working = initial;
    for _ in 0..10 {
        // Column rounds
        quarter_round(&mut working, 0, 4, 8, 12);
        quarter_round(&mut working, 1, 5, 9, 13);
        quarter_round(&mut working, 2, 6, 10, 14);
        quarter_round(&mut working, 3, 7, 11, 15);
        // Diagonal rounds
        quarter_round(&mut working, 0, 5, 10, 15);
        quarter_round(&mut working, 1, 6, 11, 12);
        quarter_round(&mut working, 2, 7, 8, 13);
        quarter_round(&mut working, 3, 4, 9, 14);
    }

    let mut out = [0u8; 64];
    for i in 0..16 {
        let word = working[i].wrapping_add(initial[i]).to_le_bytes();
        out[i * 4..i * 4 + 4].copy_from_slice(&word);
    }
    out
}

/// Encrypts or decrypts `data` in place with RFC 8439 ChaCha20.
pub fn chacha20_xor(key: &[u8; 32], nonce: &[u8; 12], counter: u32, data: &mut [u8]) {
    let mut block_counter = counter;
    for chunk in data.chunks_mut(64) {
        let keystream = chacha20_block(key, nonce, block_counter);
        for (byte, ks) in chunk.iter_mut().zip(keystream.iter()) {
            *byte ^= *ks;
        }
        block_counter = block_counter.wrapping_add(1);
    }
}

/// Deterministically derives a per-entry 96-bit nonce from a `.pak` base nonce and 64-bit `asset_id`.
pub fn derive_entry_nonce(base_nonce: &[u8; 12], asset_id: u64) -> [u8; 12] {
    let id_bytes = asset_id.to_le_bytes();
    let mut nonce = *base_nonce;
    for i in 0..8 {
        nonce[i] ^= id_bytes[i];
    }
    // Mix upper and lower halves into the final 4 bytes as well for full diffusion.
    for i in 0..4 {
        nonce[8 + i] ^= id_bytes[i].wrapping_add(id_bytes[4 + i]);
    }
    nonce
}

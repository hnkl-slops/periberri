//! Subresource Integrity.

use base64::{Engine, prelude::BASE64_STANDARD};
use sha2::{Digest, Sha256, Sha384, Sha512};

/// Whether `bytes` has one of the strongest hashes in `metadata`, or `metadata` has no hash that is known.
pub fn matches_metadata(bytes: &[u8], metadata: &str) -> bool {
    let hashes: Vec<(&str, &str)> = metadata
        .split_ascii_whitespace()
        .map(|item| item.split('?').next().unwrap_or_default())
        .map(|item| item.split_once('-').unwrap_or((item, "")))
        .filter(|(algorithm, _)| matches!(*algorithm, "sha256" | "sha384" | "sha512"))
        .collect();
    // The names sort by strength.
    let Some(strongest) = hashes.iter().map(|(algorithm, _)| *algorithm).max() else { return true };
    let actual = BASE64_STANDARD.encode(match strongest {
        "sha256" => Sha256::digest(bytes).to_vec(),
        "sha384" => Sha384::digest(bytes).to_vec(),
        _ => Sha512::digest(bytes).to_vec(),
    });
    hashes.iter().any(|(algorithm, expected)| *algorithm == strongest && *expected == actual)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_the_strongest_hash_only() {
        let sha256 = "sha256-LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ=";
        assert!(matches_metadata(b"hello", sha256));
        assert!(matches_metadata(b"hello", &format!("sha256-AAAA {sha256}?later-option")));
        assert!(!matches_metadata(b"hullo", sha256));
        assert!(!matches_metadata(b"hello", &format!("{sha256} sha512-AAAA")));
        assert!(matches_metadata(b"hello", "") && matches_metadata(b"hello", "md5-AAAA"));
    }
}

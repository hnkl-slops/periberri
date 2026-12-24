//! Atomic crash-safe file persistence for `.psav` saves and Studio project files.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Atomically writes `data` to `path` by:
/// 1. Creating parent directories if absent,
/// 2. Writing to a unique `.tmp` sibling file,
/// 3. Calling `sync_all()` to flush file contents and metadata to disk,
/// 4. Atomically replacing `path` via `std::fs::rename`.
pub fn atomic_write_file(path: impl AsRef<Path>, data: &[u8]) -> io::Result<()> {
    let target = path.as_ref();
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }

    let tmp_path = make_tmp_sibling(target);
    let write_result = (|| -> io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(data)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    Ok(())
}

/// Reads an entire save or project file into memory.
pub fn read_save_file(path: impl AsRef<Path>) -> io::Result<Vec<u8>> {
    fs::read(path)
}

fn make_tmp_sibling(target: &Path) -> PathBuf {
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("periberri");
    let tmp_name = format!(".{}.{}.{}.tmp", file_name, pid, seq);
    match target.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(tmp_name),
        _ => PathBuf::from(tmp_name),
    }
}

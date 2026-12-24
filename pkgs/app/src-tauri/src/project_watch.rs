//! Tells when a program changes the files of the open project on disk.

use std::path::Path;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use super::{commands::is_asset_path, is_skipped_folder, may_be_text};

/// How long the files must stay unchanged before a change is told, so that a checkout is told once.
const QUIET: Duration = Duration::from_millis(250);
/// The longest a change waits while other files keep changing.
const MAX_WAIT: Duration = Duration::from_secs(2);

/// Watches a project folder until it is dropped.
pub struct ProjectWatch {
    _watcher: RecommendedWatcher,
}

/// Calls `on_change` once for each burst of changes to what Studio reads from `project_dir`.
pub fn watch_project(project_dir: &Path, on_change: impl Fn() + Send + 'static) -> Result<ProjectWatch, String> {
    // The system reports the real paths of files, so a project opened through a link needs its own.
    let root = project_dir
        .canonicalize()
        .map_err(|e| format!("failed to watch {}: {e}", project_dir.display()))?;
    let (sender, changes) = mpsc::channel();
    let watched_root = root.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        // After an error it is unknown what changed, so the project is read again.
        if event.map_or(true, |event| concerns_project(&watched_root, &event)) {
            let _ = sender.send(());
        }
    })
    .map_err(|e| format!("failed to watch files: {e}"))?;
    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|e| format!("failed to watch {}: {e}", root.display()))?;
    thread::spawn(move || tell_bursts(&changes, on_change));
    Ok(ProjectWatch { _watcher: watcher })
}

/// Ends when the watcher, which holds the sender of `changes`, is dropped.
fn tell_bursts(changes: &Receiver<()>, on_change: impl Fn()) {
    while changes.recv().is_ok() {
        let tell_by = Instant::now() + MAX_WAIT;
        loop {
            match changes.recv_timeout(QUIET.min(tell_by.saturating_duration_since(Instant::now()))) {
                Ok(()) => {}
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        on_change();
    }
}

fn concerns_project(root: &Path, event: &Event) -> bool {
    // Reading a file is reported too on Linux. Studio reads the project after each change.
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    event.need_rescan() || event.paths.iter().any(|path| is_watched_path(root, path))
}

/// Whether a change at `path` can change what Studio reads: the text files of the project and its assets.
fn is_watched_path(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let names: Vec<_> = relative.iter().map(|name| name.to_string_lossy()).collect();
    if names.iter().any(|name| is_skipped_folder(name)) {
        return false;
    }
    let Some(name) = names.last() else {
        return true;
    };
    // A folder that moved is reported without its files. One that is gone can no longer be told from a file.
    !path.is_file() || may_be_text(name) || (is_asset_path(relative) && !name.starts_with('.'))
}

#[cfg(test)]
mod tests {
    use std::{env, fs};

    use super::*;

    fn make_project(name: &str) -> std::path::PathBuf {
        let dir = env::temp_dir().join(format!("periberri_watch_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for folder in ["src", "content/main/assets/images", "dist", ".periberri/preview", "node_modules/x"] {
            fs::create_dir_all(dir.join(folder)).unwrap();
        }
        dir
    }

    #[test]
    fn only_paths_that_studio_reads_are_watched() {
        let dir = make_project("paths");
        for (path, watched) in [
            ("periberri.yaml", true),
            ("src/main.ts", true),
            ("content/main/assets/images/hero.png", true),
            ("content/main/assets/images/.DS_Store", false),
            ("src/notes.txt", true),
            ("src/.main.ts.copying", false),
            ("dist/boot.pak", false),
            ("dist/meta.json", false),
            (".periberri/assets.gen.ts", false),
            ("node_modules/x/index.ts", false),
        ] {
            fs::write(dir.join(path), "x").unwrap();
            assert_eq!(is_watched_path(&dir, &dir.join(path)), watched, "{path}");
        }
        assert!(is_watched_path(&dir, &dir.join("removed-folder")));
        assert!(!is_watched_path(&dir, &dir.join(".periberri/removed-folder")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tells_a_burst_of_changes_once_and_stops_when_dropped() {
        let dir = make_project("burst");
        // Files made just before the watch starts may still be reported to it.
        thread::sleep(Duration::from_millis(500));
        let (sender, told) = mpsc::channel();
        let watch = watch_project(&dir, move || {
            let _ = sender.send(());
        })
        .expect("watch the project");
        while told.recv_timeout(Duration::from_secs(1)).is_ok() {}

        fs::write(dir.join("dist/boot.pak"), "pak").unwrap();
        fs::write(dir.join(".periberri/assets.gen.ts"), "gen").unwrap();
        assert!(told.recv_timeout(Duration::from_secs(1)).is_err(), "what a build writes is not a change");

        for index in 0..50 {
            fs::write(dir.join(format!("src/file{index}.ts")), "x").unwrap();
        }
        told.recv_timeout(Duration::from_secs(10)).expect("the change is told");
        assert!(told.recv_timeout(Duration::from_secs(1)).is_err(), "the burst is told once");

        fs::rename(dir.join("src"), dir.join("code")).unwrap();
        told.recv_timeout(Duration::from_secs(10)).expect("a moved folder is told");

        drop(watch);
        fs::write(dir.join("code/late.ts"), "x").unwrap();
        assert!(told.recv_timeout(Duration::from_secs(1)).is_err(), "a dropped watch tells nothing");
        let _ = fs::remove_dir_all(&dir);
    }
}

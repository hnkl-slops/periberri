//! Finds the engine sources, Node.js scripts and compiler the Studio runs.
//!
//! An installed app carries them as `engine.tar.gz`, made by `scripts/packEngine.mjs`, and unpacks it into the user's
//! data directory on first use, because an app bundle must not change after it is signed, and it holds programs that
//! would each need a signature inside one.
//! A Studio started from the repository uses the repository itself.

use std::env;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

use crate::{configure_tool_command, resolve_binary};

const ARCHIVE: &str = "engine.tar.gz";
const ARCHIVE_HASH: &str = "engine.sha256";
const NOTICES: &str = "THIRD_PARTY_LICENSES.txt";

struct BundledEngine {
    resource_dir: PathBuf,
    /// Holds one folder per unpacked engine, named after the hash of its archive.
    engines_dir: PathBuf,
}

static BUNDLED: OnceLock<BundledEngine> = OnceLock::new();
static UNPACKED: OnceLock<Result<PathBuf, String>> = OnceLock::new();

/// Makes the Studio use the engine archive in `resource_dir`, if the app was built with one.
pub fn use_bundled_engine(resource_dir: PathBuf, data_dir: &Path) {
    if resource_dir.join(ARCHIVE).is_file() {
        BUNDLED.get_or_init(|| BundledEngine {
            resource_dir,
            engines_dir: data_dir.join("engines"),
        });
    }
}

/// Does the same for a Studio that runs without a window, with a throwaway place for the unpacked engine.
pub fn use_engine_beside_executable() {
    let Some(dir) = env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)) else {
        return;
    };
    // On macOS the executable is in `Contents/MacOS/` and the archive in `Contents/Resources/`.
    let resource_dir = [dir.join("../Resources"), dir].into_iter().find(|dir| dir.join(ARCHIVE).is_file());
    if let Some(resource_dir) = resource_dir {
        use_bundled_engine(resource_dir, &env::temp_dir().join("periberri-studio"));
    }
}

pub fn is_bundled() -> bool {
    BUNDLED.get().is_some()
}

/// Root of a folder laid out like the repository: `pkgs/`, `native/` and `examples/`.
pub fn engine_root() -> Result<PathBuf, String> {
    match BUNDLED.get() {
        Some(bundled) => UNPACKED
            .get_or_init(|| unpack(&bundled.resource_dir, &bundled.engines_dir))
            .clone(),
        None => Ok(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")),
    }
}

/// Command that runs a Node.js script, given by its path from the engine root.
pub fn node_script(script: &str) -> Result<Command, String> {
    let root = engine_root()?;
    let node = if is_bundled() { root.join(format!("bin/node{}", env::consts::EXE_SUFFIX)) } else { resolve_binary("node") };
    let mut cmd = Command::new(node);
    configure_tool_command(&mut cmd);
    // Each call starts Node.js anew, which would otherwise compile Vite again every time.
    cmd.env("NODE_COMPILE_CACHE", env::temp_dir().join("periberri-studio-node-cache"));
    cmd.arg(root.join(script));
    Ok(cmd)
}

/// Command that runs `perry compile` for `target`, with the compiler at `chosen` or else the one of the Studio.
pub fn perry_compile(target: &str, chosen: Option<&Path>) -> Result<Command, String> {
    let mut cmd = Command::new(match chosen {
        Some(perry) => perry.to_path_buf(),
        None => studio_perry()?,
    });
    configure_tool_command(&mut cmd);
    cmd.arg("compile");
    if is_bundled() {
        // Perry otherwise compiles a smaller copy of its runtime for each game, which needs Rust.
        cmd.arg("--no-auto-optimize");
        // Perry refuses a library that changed since the last build of a game. These change with every Studio.
        cmd.env("PERRY_LOCK_UPDATE", "@periberri/wgpu-native,@periberri/gui-native,@periberri/audio-native,@periberri/fetch-native");
    }
    if target == "windows" {
        // Perry 0.5.1665 cannot assemble the method copies of this optimisation for Windows.
        // https://github.com/PerryTS/perry/issues/14982
        cmd.env("PERRY_PTR_SHAPE_THIS", "0");
        cmd.args(["--windows-subsystem", "windows"]);
    }
    if cfg!(windows)
        && chosen.is_none()
        && let Some(perry) = bundled_perry()?
    {
        // Perry 0.5.1665 does not look for its libraries in the `lib/` beside its `bin/` on Windows.
        cmd.env("PERRY_LIB_DIR", engine_root()?.join("perry/lib"));
        // Perry 0.5.1665 stops when it finds no clang, and then has its own LLVM do the work. Any program will do.
        cmd.env("PERRY_LLVM_CLANG", perry);
    }
    Ok(cmd)
}

/// The Perry compiler that builds use unless the project names another: the one in the installed app, or the one that
/// `pnpm install` puts into the repository.
pub fn studio_perry() -> Result<PathBuf, String> {
    if let Some(perry) = bundled_perry()? {
        return Ok(perry);
    }
    let installed = engine_root()?.join("pkgs/app/node_modules/.bin").join(if cfg!(windows) { "perry.cmd" } else { "perry" });
    Ok(if installed.is_file() { installed } else { resolve_binary("perry") })
}

/// The Perry compiler inside the unpacked engine. The Linux app carries none.
pub fn bundled_perry() -> Result<Option<PathBuf>, String> {
    if !is_bundled() {
        return Ok(None);
    }
    Ok(Some(engine_root()?.join(format!("perry/bin/perry{}", env::consts::EXE_SUFFIX))).filter(|perry| perry.is_file()))
}

/// Copies the licence texts of what the Studio links into games, which have to go along with them.
pub fn copy_notices(dest_dir: &Path) -> Result<(), String> {
    if !is_bundled() {
        return Ok(());
    }
    let target = dest_dir.join(NOTICES);
    fs::copy(engine_root()?.join(NOTICES), &target)
        .map(|_| ())
        .map_err(|e| format!("failed to write {}: {e}", target.display()))
}

/// Unpacks the archive unless that was done before, and removes the engines of other Studio builds.
fn unpack(resource_dir: &Path, engines_dir: &Path) -> Result<PathBuf, String> {
    let hash_file = resource_dir.join(ARCHIVE_HASH);
    let hash = fs::read_to_string(&hash_file).map_err(|e| format!("failed to read {}: {e}", hash_file.display()))?;
    let target = engines_dir.join(hash.trim());
    if target.is_dir() {
        return Ok(target);
    }

    // Unpacked under another name first, so that an interrupted run is not mistaken for a complete engine.
    let partial = engines_dir.join(format!("partial-{}", std::process::id()));
    remove_dir(&partial)?;
    fs::create_dir_all(&partial).map_err(|e| format!("failed to create {}: {e}", partial.display()))?;
    // Git for Windows brings a tar of its own, which takes `C:` for the name of another computer.
    let tar = env::var_os("SystemRoot")
        .map_or_else(|| PathBuf::from("tar"), |root| PathBuf::from(root).join("System32/tar.exe"));
    let mut cmd = Command::new(tar);
    configure_tool_command(&mut cmd);
    let out = cmd
        .arg("-xzf")
        .arg(resource_dir.join(ARCHIVE))
        .arg("-C")
        .arg(&partial)
        .output()
        .map_err(|e| format!("could not start tar: {e}"))?;
    if !out.status.success() {
        return Err(format!("failed to unpack the engine: {}", String::from_utf8_lossy(&out.stderr)));
    }
    if let Err(e) = fs::rename(&partial, &target) {
        // Another Studio window may have finished first.
        if !target.is_dir() {
            return Err(format!("failed to move the engine to {}: {e}", target.display()));
        }
    }

    let others = fs::read_dir(engines_dir).map_err(|e| format!("failed to read {}: {e}", engines_dir.display()))?;
    for dir in others.flatten().map(|entry| entry.path()).filter(|dir| *dir != target) {
        // A leftover engine only takes up space.
        if let Err(e) = remove_dir(&dir) {
            eprintln!("{e}");
        }
    }
    Ok(target)
}

fn remove_dir(dir: &Path) -> Result<(), String> {
    match fs::remove_dir_all(dir) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(format!("failed to remove {}: {e}", dir.display())),
        _ => Ok(()),
    }
}

/// Copies the example projects that `examples_dir` does not have yet. Ones already there may hold the user's edits.
pub fn install_examples(engine_root: &Path, examples_dir: &Path) -> Result<(), String> {
    let source = engine_root.join("examples");
    let entries = fs::read_dir(&source).map_err(|e| format!("failed to read {}: {e}", source.display()))?;
    for entry in entries.flatten() {
        let target = examples_dir.join(entry.file_name());
        if !target.exists() {
            copy_dir(&entry.path(), &target)
                .map_err(|e| format!("failed to copy an example to {}: {e}", target.display()))?;
        }
    }
    Ok(())
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unpacks_once_replaces_older_engines_and_keeps_edited_examples() {
        let tmp = env::temp_dir().join(format!("periberri_engine_{}", std::process::id()));
        remove_dir(&tmp).expect("clean");
        let (content, resources, engines) = (tmp.join("content"), tmp.join("resources"), tmp.join("engines"));
        fs::create_dir_all(content.join("examples/demo/src")).expect("create content");
        fs::create_dir_all(&resources).expect("create resources");
        fs::create_dir_all(engines.join("older")).expect("create older engine");
        fs::write(content.join("examples/demo/src/main.ts"), "original").expect("write example");
        let status = Command::new("tar")
            .arg("-czf")
            .arg(resources.join(ARCHIVE))
            .arg("-C")
            .arg(&content)
            .arg(".")
            .status()
            .expect("run tar");
        assert!(status.success());
        fs::write(resources.join(ARCHIVE_HASH), "abc").expect("write hash");

        let root = unpack(&resources, &engines).expect("unpack");
        assert_eq!(root, engines.join("abc"));
        assert!(!engines.join("older").exists());

        fs::write(root.join("cache"), "kept").expect("write cache");
        unpack(&resources, &engines).expect("unpack again");
        assert!(root.join("cache").exists());

        let examples = tmp.join("examples");
        install_examples(&root, &examples).expect("install");
        let script = examples.join("demo/src/main.ts");
        assert_eq!(fs::read_to_string(&script).expect("read"), "original");
        fs::write(&script, "edited").expect("edit");
        install_examples(&root, &examples).expect("install again");
        assert_eq!(fs::read_to_string(&script).expect("read"), "edited");

        remove_dir(&tmp).expect("clean");
    }
}

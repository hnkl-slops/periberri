//! PeriBerri Studio Rust 2024 Backend (`src-tauri`).
//!
//! Provides atomic file persistence (`periberri_fs::atomic_write_file`),
//! on-disk project materialization and directory loading, timestamped level-sketch
//! snapshot history, `.pak` archive building, `perry` toolchain detection and compilation,
//! and native preview process launching.

pub mod build_command;
mod engine;
mod ios_sdk;
#[cfg(feature = "desktop")]
mod project_watch;
mod windows_sdk;

use std::collections::BTreeMap;
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use periberri_fs::{AssetKind, PakBuilder, atomic_write_file, read_save_file};

/// Status of an individual toolchain check.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
#[cfg_attr(feature = "desktop", serde(rename_all = "lowercase"))]
pub enum CheckStatus {
    Ok,
    Warning,
    Missing,
}

impl CheckStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Warning => "warning",
            Self::Missing => "missing",
        }
    }
}

/// Page that tells how to get a missing tool.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct HelpLink {
    pub label: &'static str,
    pub url: &'static str,
}

/// Single toolchain diagnostic item.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct ToolCheck {
    pub id: String,
    pub label: String,
    pub status: CheckStatus,
    pub version: Option<String>,
    pub detail: String,
    pub links: Vec<HelpLink>,
}

/// Aggregated environment report.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct DoctorReport {
    pub host_os: String,
    pub host_arch: String,
    pub checks: Vec<ToolCheck>,
}

/// Default on-disk directories resolved for PeriBerri Studio projects and workspace examples.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct WorkspaceInfo {
    pub projects_root: String,
    pub examples_root: Option<String>,
}

/// Relative text file entry used when materializing or reading a project directory on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize, serde::Deserialize))]
pub struct ProjectTextEntry {
    pub path: String,
    pub content: String,
}

/// What Studio compares with what it holds, to find what another program changed in a project.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct ProjectDiskState {
    pub files: Vec<ProjectTextEntry>,
    /// Text files that are there but could not be read, as while another program writes them.
    pub unreadable: Vec<String>,
    /// A stamp of each asset by its path from the project. It differs once the file has changed.
    pub assets: BTreeMap<String, String>,
}

/// Metadata for a saved level-sketch snapshot (⌘S history).
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct SnapshotRecord {
    pub id: String,
    pub level_name: String,
    pub label: String,
    pub timestamp_ms: u64,
    pub byte_len: usize,
}

/// Result of running a project in its own native window.
///
/// `launched` is true only when the game process was still running after `PREVIEW_STARTUP_GRACE`.
/// `stdout`, `stderr` and `exit_code` belong to the last step that ran (named by `command`).
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct NativePreviewResult {
    pub launched: bool,
    pub command: String,
    pub message: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
}

/// Whether a script that works on a project folder succeeded, with everything it printed.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct ScriptOutput {
    pub ok: bool,
    pub output: String,
}

/// Result of running the tests of a project, with everything Vitest printed.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct ProjectTestOutput {
    pub ok: bool,
    pub output: String,
    pub files: Vec<TestFileResult>,
}

/// Whether the tests of one file passed. `path` starts at the project folder.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct TestFileResult {
    pub path: String,
    pub passed: bool,
}

/// Result of bundling a project's `entryScript` for Studio's live runtime preview.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct PreviewBundleOutput {
    pub ok: bool,
    pub html: String,
    pub entry_script: String,
    pub error: Option<String>,
}

/// The asset files of a project, and the address that a page loads them from.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct ProjectAssetList {
    pub base_url: String,
    pub files: Vec<String>,
}

/// What copying files into a project did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct CopyOutcome {
    pub copied: Vec<String>,
    /// Files that were there already. Nothing was copied then.
    pub existing: Vec<String>,
}

/// The files of a project that can be the icon of its app.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct ProjectIconList {
    pub base_url: String,
    pub files: Vec<String>,
    /// Whether a build would find the icon that the project names now.
    pub current_exists: bool,
}

/// Whom a build is for: the developers of the game, or its players.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BuildMode {
    /// Leaves the `.pak` files unencrypted, takes models that forbid redistribution, and keeps debug symbols.
    Dev,
    Release,
}

/// How the player may turn a phone or a tablet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScreenOrientation {
    Any,
    Portrait,
    Landscape,
}

/// Options for assembling a platform application bundle (e.g. macOS `.app`).
#[derive(Debug, Clone, PartialEq, Eq)]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleOptions {
    pub app_name: String,
    pub bundle_id: String,
    pub version: String,
    pub icon_path: Option<String>,
    pub macos_sign_identity: Option<String>,
    pub orientation: ScreenOrientation,
}

impl Default for BundleOptions {
    fn default() -> Self {
        Self {
            app_name: "PeriBerri Game".to_owned(),
            bundle_id: "com.periberri.game".to_owned(),
            version: "0.1.0".to_owned(),
            icon_path: None,
            macos_sign_identity: Some("-".to_owned()),
            orientation: ScreenOrientation::Any,
        }
    }
}

/// Result of invoking `perry compile` and platform bundle packaging.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct PerryBuildOutput {
    pub ok: bool,
    pub target: String,
    pub command: String,
    pub bundle_path: Option<String>,
    pub stdout: String,
    pub stderr: String,
}

/// How long a freshly started game process must survive before it is reported as launched.
const PREVIEW_STARTUP_GRACE: Duration = Duration::from_secs(2);

const DEFAULT_APP_ICON_PNG: &[u8] = include_bytes!("../icons/icon.png");

/// Resolves the PeriBerri monorepo root when running from source (`pkgs/app/src-tauri` -> `../../..`).
pub fn monorepo_root() -> Option<PathBuf> {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let root = manifest_dir.parent()?.parent()?.parent()?;
    if root.join("pnpm-workspace.yaml").exists() {
        Some(root.to_path_buf())
    } else {
        None
    }
}

/// Default writable parent directory where Studio projects are stored on disk.
pub fn default_projects_root() -> PathBuf {
    if !engine::is_bundled()
        && let Some(repo) = monorepo_root()
    {
        return repo.join(".periberri-studio").join("projects");
    }
    if let Some(home) = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE")) {
        return PathBuf::from(home).join("PeriBerriProjects");
    }
    env::temp_dir().join("periberri-projects")
}

/// Command handlers exposed to Tauri IPC (`invoke`) and direct Rust unit tests.
pub mod commands {
    use super::*;

    /// Returns the default project storage root and the folder of the example projects. An installed app
    /// keeps its own copy of the examples beside the user's projects.
    pub fn workspace_info() -> WorkspaceInfo {
        let projects_root = default_projects_root();
        let examples_root = if engine::is_bundled() {
            let examples_dir = projects_root.join("examples");
            if let Err(e) = engine::engine_root().and_then(|root| engine::install_examples(&root, &examples_dir)) {
                eprintln!("{e}");
            }
            Some(examples_dir)
        } else {
            monorepo_root().map(|r| r.join("examples"))
        }
        .filter(|p| p.is_dir())
        .map(|p| p.to_string_lossy().into_owned());
        WorkspaceInfo {
            projects_root: projects_root.to_string_lossy().into_owned(),
            examples_root,
        }
    }

    /// Answer of `materialize_project` for a folder that holds other files. The frontend compares it.
    const FOLDER_NOT_EMPTY: &str = "folder-not-empty";

    /// Writes the files of a new project into `project_dir`, making the folder. A folder that holds files already is
    /// refused, so a new project never overwrites another. Hidden entries such as `.git` do not count.
    pub fn materialize_project(project_dir: &Path, files: &[ProjectTextEntry]) -> Result<(), String> {
        fs::create_dir_all(project_dir)
            .map_err(|e| format!("failed to create project directory {}: {e}", project_dir.display()))?;
        let occupied = fs::read_dir(project_dir)
            .map_err(|e| format!("failed to read {}: {e}", project_dir.display()))?
            .flatten()
            .any(|entry| !entry.file_name().to_string_lossy().starts_with('.'));
        if occupied {
            return Err(FOLDER_NOT_EMPTY.to_owned());
        }

        for entry in files {
            let dest = project_dir.join(validate_relative_path(&entry.path)?);
            atomic_write_file(&dest, entry.content.as_bytes())
                .map_err(|e| format!("failed to write {}: {e}", dest.display()))?;
        }
        Ok(())
    }

    /// Reads text source files (`.json`, `.pbtalk`, `.ts`, `.tsx`, `.ftl`) from an existing project directory.
    pub fn read_project_dir(project_dir: &Path) -> Result<Vec<ProjectTextEntry>, String> {
        read_project_disk(project_dir).map(|disk| disk.files)
    }

    /// Reads the text files of a project and the stamps of its assets.
    pub fn read_project_disk(project_dir: &Path) -> Result<ProjectDiskState, String> {
        if !project_dir.is_dir() {
            return Err(format!(
                "project directory does not exist: {}",
                project_dir.display()
            ));
        }
        let mut disk = ProjectDiskState::default();
        collect_project_text_files(project_dir, &mut disk)?;
        disk.files.sort_by(|a, b| a.path.cmp(&b.path));
        for path in list_project_assets(project_dir) {
            let Ok(meta) = fs::metadata(project_dir.join(&path)) else { continue };
            let modified = meta.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok());
            disk.assets.insert(path, format!("{}:{}", meta.len(), modified.unwrap_or_default().as_nanos()));
        }
        Ok(disk)
    }

    /// Answers of `save_project_file` for a file that another program changed or deleted. The frontend compares them.
    pub const CHANGED_ON_DISK: &str = "changed-on-disk";
    pub const DELETED_ON_DISK: &str = "deleted-on-disk";

    /// Saves a file only while the disk holds `expected`, or no such file for `None`, so that a save never overwrites
    /// what another program wrote. A file that already holds `content` is fine too.
    pub fn save_project_file(path: &Path, content: &str, expected: Option<&str>) -> Result<usize, String> {
        match fs::read(path) {
            Ok(found) if found == content.as_bytes() => return Ok(found.len()),
            Ok(found) if expected.is_none_or(|text| text.as_bytes() != found) => return Err(CHANGED_ON_DISK.to_owned()),
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if expected.is_some() {
                    return Err(DELETED_ON_DISK.to_owned());
                }
            }
            Err(e) => return Err(format!("failed to read {}: {e}", path.display())),
        }
        atomic_save_file(path, content)
    }

    /// Atomically writes UTF-8 source text (`periberri.yaml`, `.pbtalk`, `.ts`, `.ftl`, `.scene.yaml`)
    /// using temp-file -> `sync_all` -> atomic rename via `periberri-fs`.
    pub fn atomic_save_file(path: &Path, content: &str) -> Result<usize, String> {
        let bytes = content.as_bytes();
        atomic_write_file(path, bytes).map_err(|e| format!("atomic_save_file failed: {e}"))?;
        Ok(bytes.len())
    }

    /// Moves a file or folder inside a project, making the folders the target needs. A source that is not on disk is
    /// left alone: it exists only in the editor until it is saved.
    pub fn rename_project_path(project_dir: &Path, from: &str, to: &str) -> Result<(), String> {
        let source = project_dir.join(validate_relative_path(from)?);
        let target = project_dir.join(validate_relative_path(to)?);
        if !source.exists() {
            return Ok(());
        }
        if target.exists() {
            return Err(format!("{to} already exists"));
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("failed to create {}: {e}", parent.display()))?;
        }
        fs::rename(&source, &target).map_err(|e| format!("failed to move {from} to {to}: {e}"))?;
        remove_empty_folders_above(project_dir, &source);
        Ok(())
    }

    /// Removes one file of a project and the folders it leaves empty. A file that is not on disk is left alone: it
    /// exists only in the editor.
    pub fn delete_project_file(project_dir: &Path, path: &str) -> Result<(), String> {
        let file = project_dir.join(validate_relative_path(path)?);
        if file.is_dir() {
            return Err(format!("{path} is a folder"));
        }
        match fs::remove_file(&file) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("failed to delete {path}: {e}")),
        }
        remove_empty_folders_above(project_dir, &file);
        Ok(())
    }

    /// Reads a UTF-8 project file via `periberri-fs`.
    pub fn read_project_file(path: &Path) -> Result<String, String> {
        let bytes = read_save_file(path).map_err(|e| format!("read_project_file failed: {e}"))?;
        String::from_utf8(bytes).map_err(|e| format!("UTF-8 decode error: {e}"))
    }

    /// Saves a timestamped level-sketch snapshot under `<project_dir>/.periberri/snapshots/<level_name>/`
    /// using atomic writes.
    pub fn save_level_snapshot(
        project_dir: &Path,
        level_name: &str,
        label: &str,
        json_payload: &str,
    ) -> Result<SnapshotRecord, String> {
        let safe_level = sanitize_segment(level_name);
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let id = format!("snap_{now_ms}_{}", sanitize_segment(label));
        let dir = snapshot_dir(project_dir, &safe_level);
        fs::create_dir_all(&dir).map_err(|e| format!("create snapshot dir failed: {e}"))?;

        let file_path = dir.join(format!("{id}.json"));
        atomic_write_file(&file_path, json_payload.as_bytes())
            .map_err(|e| format!("save_level_snapshot failed: {e}"))?;

        Ok(SnapshotRecord {
            id,
            level_name: safe_level,
            label: label.to_owned(),
            timestamp_ms: now_ms,
            byte_len: json_payload.len(),
        })
    }

    /// Lists saved level-sketch snapshots sorted newest-first.
    pub fn list_level_snapshots(
        project_dir: &Path,
        level_name: &str,
    ) -> Result<Vec<SnapshotRecord>, String> {
        let safe_level = sanitize_segment(level_name);
        let dir = snapshot_dir(project_dir, &safe_level);
        if !dir.exists() {
            return Ok(Vec::new());
        }

        let mut records = Vec::new();
        let entries = fs::read_dir(&dir).map_err(|e| format!("read_dir failed: {e}"))?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_owned();
            let meta = entry.metadata().ok();
            let byte_len = meta.as_ref().map(|m| m.len() as usize).unwrap_or(0);
            let ts = parse_snapshot_timestamp(&stem).unwrap_or(0);
            let label = stem
                .splitn(3, '_')
                .nth(2)
                .unwrap_or("snapshot")
                .to_owned();

            records.push(SnapshotRecord {
                id: stem,
                level_name: safe_level.clone(),
                label,
                timestamp_ms: ts,
                byte_len,
            });
        }

        records.sort_by(|a, b| {
            b.timestamp_ms
                .cmp(&a.timestamp_ms)
                .then_with(|| b.id.cmp(&a.id))
        });
        Ok(records)
    }

    /// Restores the JSON payload of a previously saved snapshot.
    pub fn restore_level_snapshot(
        project_dir: &Path,
        level_name: &str,
        snapshot_id: &str,
    ) -> Result<String, String> {
        let safe_level = sanitize_segment(level_name);
        let safe_id = sanitize_segment(snapshot_id);
        let file_path = snapshot_dir(project_dir, &safe_level).join(format!("{safe_id}.json"));
        read_project_file(&file_path)
    }

    /// Probes installed compiler and native toolchain binaries.
    pub fn run_perry_doctor() -> DoctorReport {
        let needs_rust = engine::bundled_perry().ok().flatten().is_none();
        let mut checks = vec![
            probe_binary(
                "perry",
                &engine::studio_perry().unwrap_or_else(|_| resolve_binary("perry")),
                "Perry Compiler",
                "Install Perry CLI (`perry`) for native and WebAssembly builds.",
            ),
        ];
        if cfg!(windows) {
            checks.push(windows_sdk::check());
        }
        // On Windows the C++ tools above bring the linker.
        if !cfg!(windows) {
            checks.push(probe_binary(
                "clang",
                &resolve_binary("clang"),
                if cfg!(target_os = "linux") { "Assembler" } else { "System C/C++ Linker" },
                if cfg!(target_os = "linux") { "Install Clang 15 or later." } else { "Install Xcode Command Line Tools or LLVM Clang." },
            ));
        }
        if cfg!(target_os = "linux") {
            // Perry has clang assemble the game, and then links it with `cc`.
            checks.push(probe_binary("cc", &resolve_binary("cc"), "C/C++ Linker", "Install gcc and g++."));
        }
        if needs_rust {
            // The installed Linux app carries no Perry, so it needs Rust too.
            let scope = if cfg!(target_os = "linux") { "" } else { " (only for a Studio run from source)" };
            checks.push(probe_binary(
                "rustc",
                &resolve_binary("rustc"),
                &format!("Rust Toolchain{scope}"),
                "Install Rust (`rustup`) for native backend crates.",
            ));
            checks.push(probe_binary(
                "cargo",
                &resolve_binary("cargo"),
                &format!("Cargo{scope}"),
                "Required to build native crates.",
            ));
        }

        DoctorReport {
            host_os: env::consts::OS.to_owned(),
            host_arch: env::consts::ARCH.to_owned(),
            checks,
        }
    }

    /// Runs the pipeline of the project and packs its scripts, texts and assets into `dist/*.pak`,
    /// with the same script as builds from the command line. `pak_key` is the encryption passphrase.
    pub fn build_project_dir(project_dir: &Path, pak_key: Option<&str>, mode: BuildMode) -> ScriptOutput {
        let mut cmd = match engine::node_script("pkgs/builder/scripts/buildProject.mjs") {
            Ok(cmd) => cmd,
            Err(output) => return ScriptOutput { ok: false, output },
        };
        cmd.arg(project_dir);
        if mode == BuildMode::Dev {
            cmd.arg("--dev").arg(project_dir.join("dist"));
        }
        if let Some(key) = pak_key {
            cmd.env("PERIBERRI_PAK_KEY", key);
        }
        collect_script_output(cmd)
    }

    /// Runs the tests of the project with the Vitest of the engine. `path` is the file or folder in the project to
    /// run, or empty for all of it.
    pub fn run_project_tests(project_dir: &Path, path: &str) -> ProjectTestOutput {
        run_vitest(project_dir, path).unwrap_or_else(|output| ProjectTestOutput { ok: false, output, files: Vec::new() })
    }

    fn run_vitest(project_dir: &Path, path: &str) -> Result<ProjectTestOutput, String> {
        let report_dir = project_dir.join(".periberri/vitest");
        fs::create_dir_all(&report_dir).map_err(|e| format!("failed to create {}: {e}", report_dir.display()))?;
        let report = report_dir.join("report.txt");
        // Emptied first, so that the results of an earlier run are not taken for those of a run that never started.
        fs::write(&report, "").map_err(|e| format!("failed to write {}: {e}", report.display()))?;

        let mut cmd = engine::node_script("node_modules/vitest/vitest.mjs")?;
        cmd.args(["run", "--root"])
            .arg(project_dir)
            .arg("--config")
            .arg(engine::engine_root()?.join("pkgs/app/scripts/projectTests.config.ts"))
            .env("PERIBERRI_TEST_REPORT", &report)
            .env("PERIBERRI_TEST_PATH", path)
            // Vitest writes no new snapshots on a CI server.
            .env_remove("CI");
        let ScriptOutput { ok, output } = collect_script_output(cmd);
        let report = fs::read_to_string(&report).map_err(|e| format!("failed to read {}: {e}", report.display()))?;
        let files = report
            .lines()
            .filter_map(|line| line.split_once(' '))
            // A file whose tests are all skipped has neither passed nor failed.
            .filter(|(state, _)| matches!(*state, "passed" | "failed"))
            .map(|(state, path)| TestFileResult { path: path.to_owned(), passed: state == "passed" })
            .collect();
        Ok(ProjectTestOutput { ok, output, files })
    }

    fn collect_script_output(mut cmd: Command) -> ScriptOutput {
        match cmd.output() {
            Ok(out) => ScriptOutput {
                ok: out.status.success(),
                output: format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                ),
            },
            Err(e) => ScriptOutput {
                ok: false,
                output: format!("Could not start node: {e}"),
            },
        }
    }

    /// Packs raw project files into a `PLPK` v1 `.pak` archive via `periberri-fs`.
    pub fn build_pak_archive(
        entries: &[(&str, AssetKind, &[u8])],
        encryption_key: Option<[u8; 32]>,
    ) -> Vec<u8> {
        let mut builder = PakBuilder::new();
        if let Some(key) = encryption_key {
            let nonce = [
                0x50, 0x45, 0x4C, 0x49, 0x43, 0x41, 0x4E, 0x5F, 0x50, 0x41, 0x4B, 0x01,
            ];
            builder = builder.with_encryption(key, nonce);
        }
        for (logical_path, kind, data) in entries {
            builder.add_path(logical_path, *kind as u16, data);
        }
        builder.build()
    }

    /// Compiles the project's `entryScript` with `perry compile` into a game that draws
    /// through wgpu, and starts it. Blocks until the game is up or a step has failed.
    /// `on_progress` hears how far the compiler is.
    pub fn launch_native_preview(
        project_dir: &Path,
        app_name: &str,
        theme: &str,
        on_progress: impl FnMut(CompileProgress),
    ) -> NativePreviewResult {
        let StagedProject { stage_dir, perry } = match stage_native_project(project_dir, env::consts::OS, PakSource::Preview) {
            Ok(staged) => staged,
            Err(failure) => return failure,
        };
        let slug = sanitize_segment(app_name);
        let command = format!("perry compile main.ts -o bin/{slug}");
        let binary = stage_dir.join("bin").join(format!("{slug}{}", env::consts::EXE_SUFFIX));
        // Removing the old program first keeps a failed compile from being mistaken for a fresh one.
        if binary.is_file()
            && let Err(e) = fs::remove_file(&binary)
        {
            return preview_failure(&command, format!("failed to remove {}: {e}", binary.display()));
        }
        if let Err(e) = fs::create_dir_all(stage_dir.join("bin")) {
            return preview_failure(&command, format!("failed to create {}/bin: {e}", stage_dir.display()));
        }

        let mut cmd = match engine::perry_compile(env::consts::OS, perry.as_deref()) {
            Ok(cmd) => cmd,
            Err(message) => return preview_failure(&command, message),
        };
        cmd.args(["main.ts", "-o", &format!("bin/{slug}")])
            .current_dir(&stage_dir);
        if let Err(failure) = check_preview_step(&command, run_compiler(&mut cmd, on_progress)) {
            return failure;
        }
        if !binary.is_file() {
            return preview_failure(
                &command,
                format!("`{command}` finished but {} is missing.", binary.display()),
            );
        }
        start_preview_process(&binary, &stage_dir, theme)
    }

    /// Bundles any PeriBerri project's `entryScript` (+ in-memory editor overlays) into preview HTML via `scripts/bundleProjectPreview.mjs`.
    pub fn bundle_project_preview(
        project_dir: &str,
        entry_script: Option<&str>,
        overlay_files: &[ProjectTextEntry],
    ) -> PreviewBundleOutput {
        use std::io::Write;

        let mut cmd = match engine::node_script("pkgs/app/scripts/bundleProjectPreview.mjs") {
            Ok(cmd) => cmd,
            Err(error) => {
                return PreviewBundleOutput {
                    ok: false,
                    html: String::new(),
                    entry_script: entry_script.unwrap_or_default().to_owned(),
                    error: Some(error),
                };
            }
        };

        let overlays_json: Vec<String> = overlay_files
            .iter()
            .map(|f| {
                format!(
                    "{{\"path\":{},\"content\":{}}}",
                    json_str(&f.path),
                    json_str(&f.content)
                )
            })
            .collect();
        let entry_json = match entry_script {
            Some(s) if !s.trim().is_empty() => json_str(s),
            _ => "null".to_owned(),
        };
        let req_json = format!(
            "{{\"projectDir\":{},\"entryScript\":{},\"overlayFiles\":[{}]}}",
            json_str(project_dir),
            entry_json,
            overlays_json.join(",")
        );

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                return PreviewBundleOutput {
                    ok: false,
                    html: String::new(),
                    entry_script: String::new(),
                    error: Some(format!("Failed to launch node preview bundler: {e}")),
                };
            }
        };

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(req_json.as_bytes());
        }

        match child.wait_with_output() {
            Ok(out) => {
                let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
                let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
                #[cfg(feature = "desktop")]
                {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&stdout) {
                        let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                        let html = val
                            .get("html")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_owned();
                        let entry = val
                            .get("entryScript")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_owned();
                        let err = val
                            .get("error")
                            .and_then(|v| v.as_str())
                            .map(ToOwned::to_owned)
                            .or_else(|| if ok { None } else { Some(stderr) });
                        return PreviewBundleOutput {
                            ok,
                            html,
                            entry_script: entry,
                            error: err,
                        };
                    }
                }
                PreviewBundleOutput {
                    ok: out.status.success(),
                    html: stdout,
                    entry_script: entry_script.unwrap_or_default().to_owned(),
                    error: if out.status.success() { None } else { Some(stderr) },
                }
            }
            Err(e) => PreviewBundleOutput {
                ok: false,
                html: String::new(),
                entry_script: String::new(),
                error: Some(format!("Preview bundler wait error: {e}")),
            },
        }
    }

    /// Makes edited UI layers into modules for the running preview. The request and the answer are the JSON of
    /// `scripts/bundleUiLayers.mjs`.
    pub fn bundle_ui_layers(request: &str) -> Result<String, String> {
        use std::io::Write;

        let mut child = engine::node_script("pkgs/app/scripts/bundleUiLayers.mjs")?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start node: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(request.as_bytes()).map_err(|e| format!("Could not write to node: {e}"))?;
        }
        let out = child.wait_with_output().map_err(|e| format!("Could not read from node: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
        }
        String::from_utf8(out.stdout).map_err(|e| format!("The answer of node is not text: {e}"))
    }

    /// Whether `relative` is a file under `content/<group>/assets/`.
    pub(crate) fn is_asset_path(relative: &Path) -> bool {
        let parts: Vec<_> = relative.components().map(|part| part.as_os_str()).collect();
        parts.len() > 3 && parts[0] == "content" && parts[2] == "assets"
    }

    /// Reads an asset of the project by its path from the project, or a `.pak` file from where the preview packs them.
    pub fn read_project_asset(project_dir: &Path, name: &str) -> Option<Vec<u8>> {
        let relative = Path::new(name);
        if !relative.components().all(|part| matches!(part, Component::Normal(_))) {
            return None;
        }
        if is_asset_path(relative) {
            fs::read(project_dir.join(relative)).ok()
        } else if name.ends_with(".pak") {
            fs::read(project_dir.join(".periberri/preview").join(relative)).ok()
        } else {
            None
        }
    }

    /// Lists the assets of every content group by their path from the project, without those whose name starts with a dot.
    pub fn list_project_assets(project_dir: &Path) -> Vec<String> {
        let groups = fs::read_dir(project_dir.join("content")).into_iter().flatten().flatten();
        let mut files = Vec::new();
        let mut folders: Vec<PathBuf> = groups.map(|group| group.path().join("assets")).collect();
        while let Some(folder) = folders.pop() {
            let Ok(entries) = fs::read_dir(&folder) else { continue };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    folders.push(path);
                } else if !entry.file_name().to_string_lossy().starts_with('.')
                    && let Ok(relative) = path.strip_prefix(project_dir)
                {
                    files.push(relative.to_string_lossy().replace('\\', "/"));
                }
            }
        }
        files.sort();
        files
    }

    /// Lists the files of a project by their path from its folder, without those whose name starts with a dot.
    pub fn list_project_files(project_dir: &Path) -> Result<Vec<String>, String> {
        let mut files = Vec::new();
        visit_project_files(project_dir, &mut |path, name| {
            if !name.starts_with('.') {
                files.extend(project_relative_path(project_dir, path));
            }
        })?;
        files.sort();
        Ok(files)
    }

    /// Copies files and folders from anywhere on the disk into `folder` of a project, which is empty for the project
    /// folder itself. Unless `replace` is set, it copies nothing when a file is there already or among `unsaved`, the
    /// files that only the editor holds yet.
    pub fn copy_into_project(
        project_dir: &Path,
        sources: &[PathBuf],
        folder: &str,
        unsaved: &[String],
        replace: bool,
    ) -> Result<CopyOutcome, String> {
        let folder = match folder {
            "" => project_dir.to_path_buf(),
            folder => project_dir.join(validate_relative_path(folder)?),
        };
        let mut copies = BTreeMap::new();
        for source in sources {
            let name = source.file_name().ok_or_else(|| format!("{} has no name", source.display()))?;
            let target = folder.join(name);
            let real_source = source.canonicalize().map_err(|e| format!("failed to read {}: {e}", source.display()))?;
            if target.canonicalize().is_ok_and(|target| target == real_source) {
                return Err(format!("{} is in this folder already", name.display()));
            }
            if folder.canonicalize().is_ok_and(|folder| folder.starts_with(&real_source)) {
                return Err(format!("{} cannot be copied into itself", name.display()));
            }
            list_copies(source, &target, &mut copies)?;
        }

        let paths: Vec<String> = copies.keys().filter_map(|target| project_relative_path(project_dir, target)).collect();
        if !replace {
            let existing: Vec<String> = paths
                .iter()
                .filter(|path| unsaved.contains(path) || project_dir.join(path).exists())
                .cloned()
                .collect();
            if !existing.is_empty() {
                return Ok(CopyOutcome { copied: Vec::new(), existing });
            }
        }
        for (target, source) in &copies {
            copy_file(source, target).map_err(|e| format!("failed to copy {}: {e}", source.display()))?;
        }
        Ok(CopyOutcome { copied: paths, existing: Vec::new() })
    }

    /// Lists the files anywhere in the project that can be the icon of its app, by their path from the project folder.
    pub fn list_project_icons(project_dir: &Path) -> Result<Vec<String>, String> {
        let mut files = Vec::new();
        visit_project_files(project_dir, &mut |path, name| {
            if is_app_icon_name(name) {
                files.extend(project_relative_path(project_dir, path));
            }
        })?;
        files.sort();
        Ok(files)
    }

    /// Reads a file that `list_project_icons` can list, for showing it.
    pub fn read_project_icon(project_dir: &Path, name: &str) -> Option<Vec<u8>> {
        let relative = Path::new(name);
        let is_listed_folder = |part| {
            matches!(part, Component::Normal(name) if name.to_str().is_some_and(|name| !is_skipped_folder(name)))
        };
        if !relative.components().all(is_listed_folder) || !is_app_icon_name(relative.file_name()?.to_str()?) {
            return None;
        }
        fs::read(project_dir.join(relative)).ok()
    }

    /// Invokes real `perry compile` inside `project_dir` and packages platform bundles (e.g. macOS `.app`).
    pub fn run_perry_compile(
        project_dir: &Path,
        app_slug: &str,
        target: &str,
        mode: BuildMode,
        embed_pak: bool,
        enable_steam: bool,
        bundle: Option<&BundleOptions>,
    ) -> PerryBuildOutput {
        // Perry needs a clang to embed files on Windows, and the Studio carries none. For iOS it embeds nothing.
        let embed_pak = embed_pak && target != "windows" && !target.starts_with("ios");
        let slug = sanitize_segment(app_slug);
        let pak_source = if embed_pak { PakSource::Embedded } else { PakSource::BesideApp };
        let StagedProject { stage_dir, perry } = match stage_native_project(project_dir, target, pak_source) {
            Ok(staged) => staged,
            Err(failure) => {
                return PerryBuildOutput {
                    ok: false,
                    target: target.to_owned(),
                    command: failure.command,
                    bundle_path: None,
                    stdout: failure.stdout,
                    stderr: format!("{}\n{}", failure.message, failure.stderr),
                };
            }
        };

        let out_dir = project_dir.join("dist").join(target);
        if let Err(err) = fs::create_dir_all(&out_dir) {
            return PerryBuildOutput {
                ok: false,
                target: target.to_owned(),
                command: "perry compile".to_owned(),
                bundle_path: None,
                stdout: String::new(),
                stderr: format!("Failed to create output directory {}: {err}", out_dir.display()),
            };
        }

        let mut args = vec!["main.ts".to_owned()];

        // Native host is Perry's default when `--target` is omitted (e.g. `macos` on macOS).
        if target != env::consts::OS {
            args.push("--target".to_owned());
            args.push(target.to_owned());
        }

        // Perry names an embedded file after the path it was given, so the archives are copied
        // under the build directory's `dist/` and keep their `$perryfs/dist/<name>.pak` names.
        if embed_pak && target != "web" {
            let stage_dist = stage_dir.join("dist");
            let copied = fs::remove_dir_all(&stage_dist)
                .or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) })
                .map_err(|e| format!("failed to clean {}: {e}", stage_dist.display()))
                .and_then(|()| {
                    fs::create_dir_all(&stage_dist)
                        .map_err(|e| format!("failed to create {}: {e}", stage_dist.display()))
                })
                .and_then(|()| copy_pak_files_into(project_dir, &stage_dist));
            if let Err(err) = copied {
                return PerryBuildOutput {
                    ok: false,
                    target: target.to_owned(),
                    command: "perry compile".to_owned(),
                    bundle_path: None,
                    stdout: String::new(),
                    stderr: err,
                };
            }
            if let Ok(entries) = fs::read_dir(&stage_dist) {
                let mut pak_files: Vec<String> = entries
                    .flatten()
                    .filter_map(|e| e.file_name().to_str().map(|name| format!("./dist/{name}")))
                    .collect();
                pak_files.sort();
                for pak in pak_files {
                    args.push("--embed".to_owned());
                    args.push(pak);
                }
            }
        }

        if !target.starts_with("ios") {
            // Perry otherwise uses every instruction of this machine's CPU, and the game crashes on older ones.
            args.push("--march".to_owned());
            args.push("generic".to_owned());
        }
        if mode == BuildMode::Dev {
            args.push("--debug-symbols".to_owned());
        }

        if enable_steam && target != "web" {
            args.push("--define".to_owned());
            args.push("PERIBERRI_STEAMWORKS=true".to_owned());
        }

        let built_bin = if target == "windows" {
            out_dir.join(format!("{slug}.exe"))
        } else {
            out_dir.join(&slug)
        };
        args.push("-o".to_owned());
        args.push(built_bin.to_string_lossy().into_owned());

        let command = format!("perry compile {}", args.join(" "));
        let configured = engine::perry_compile(target, perry.as_deref()).and_then(|mut cmd| {
            if target.starts_with("ios") {
                ios_sdk::configure(&mut cmd, target, &stage_dir.join("ios-lib"))?;
            }
            Ok(cmd)
        });
        let mut cmd = match configured {
            Ok(cmd) => cmd,
            Err(stderr) => {
                return PerryBuildOutput {
                    ok: false,
                    target: target.to_owned(),
                    command,
                    bundle_path: None,
                    stdout: String::new(),
                    stderr,
                };
            }
        };
        cmd.args(&args).current_dir(&stage_dir);

        match cmd.output() {
            Ok(out) => {
                let mut ok = out.status.success();
                let mut stdout = String::from_utf8_lossy(&out.stdout).into_owned();
                let mut stderr = String::from_utf8_lossy(&out.stderr).into_owned();
                let mut bundle_path: Option<String> = None;

                if ok {
                    let default_opts = BundleOptions {
                        app_name: slug.clone(),
                        bundle_id: format!("com.periberri.{}", slug.replace('_', "-")),
                        version: "0.1.0".to_owned(),
                        icon_path: None,
                        macos_sign_identity: Some("-".to_owned()),
                        orientation: ScreenOrientation::Any,
                    };
                    let opts = bundle.unwrap_or(&default_opts);

                    if target == "macos" {
                        match assemble_macos_app_bundle(
                            project_dir,
                            &built_bin,
                            &slug,
                            embed_pak,
                            opts,
                        ) {
                            Ok((app_dir, bundle_notes)) => {
                                if !stdout.ends_with('\n') && !stdout.is_empty() {
                                    stdout.push('\n');
                                }
                                stdout.push_str(&bundle_notes);
                                bundle_path = Some(app_dir.to_string_lossy().into_owned());
                            }
                            Err(err) => {
                                ok = false;
                                if !stderr.ends_with('\n') && !stderr.is_empty() {
                                    stderr.push('\n');
                                }
                                stderr.push_str(&err);
                            }
                        }
                    } else if target.starts_with("ios") {
                        match finish_ios_app_bundle(project_dir, &out_dir, target, &slug, opts) {
                            Ok((app_dir, notes)) => {
                                stdout.push_str(&notes);
                                bundle_path = Some(app_dir.to_string_lossy().into_owned());
                            }
                            Err(err) => {
                                ok = false;
                                stderr.push_str(&format!("\n{err}"));
                            }
                        }
                    } else if target == "windows" || target == "linux" {
                        match engine::copy_notices(&out_dir)
                            .and_then(|()| stage_portable_bundle(project_dir, &out_dir, embed_pak))
                        {
                            Ok(notes) => {
                                if !notes.is_empty() {
                                    if !stdout.ends_with('\n') && !stdout.is_empty() {
                                        stdout.push('\n');
                                    }
                                    stdout.push_str(&notes);
                                }
                                bundle_path = Some(out_dir.to_string_lossy().into_owned());
                            }
                            Err(err) => {
                                ok = false;
                                stderr.push_str(&format!("\n{err}"));
                            }
                        }
                    } else {
                        bundle_path = Some(built_bin.to_string_lossy().into_owned());
                    }
                }

                PerryBuildOutput {
                    ok,
                    target: target.to_owned(),
                    command,
                    bundle_path,
                    stdout,
                    stderr,
                }
            }
            Err(err) => PerryBuildOutput {
                ok: false,
                target: target.to_owned(),
                command,
                bundle_path: None,
                stdout: String::new(),
                stderr: format!(
                    "Failed to invoke `{}` in {}: {err}",
                    cmd.get_program().display(),
                    stage_dir.display()
                ),
            },
        }
    }
}

/// Wraps a PNG image into a valid Apple `.icns` container (`ic07`..`ic10`).
pub fn build_icns_from_png(png_bytes: &[u8]) -> Vec<u8> {
    if png_bytes.starts_with(b"icns") {
        return png_bytes.to_vec();
    }
    // PNG signature (8 bytes) + IHDR length (4) + "IHDR" (4) + width (4 BE)
    let width = if png_bytes.len() >= 24 && &png_bytes[12..16] == b"IHDR" {
        u32::from_be_bytes([png_bytes[16], png_bytes[17], png_bytes[18], png_bytes[19]])
    } else {
        256
    };
    let chunk_tag: &[u8; 4] = if width >= 1024 {
        b"ic10"
    } else if width >= 512 {
        b"ic09"
    } else if width >= 256 {
        b"ic08"
    } else {
        b"ic07"
    };

    let chunk_len = (8 + png_bytes.len()) as u32;
    let total_len = 8 + chunk_len;
    let mut out = Vec::with_capacity(total_len as usize);
    out.extend_from_slice(b"icns");
    out.extend_from_slice(&total_len.to_be_bytes());
    out.extend_from_slice(chunk_tag);
    out.extend_from_slice(&chunk_len.to_be_bytes());
    out.extend_from_slice(png_bytes);
    out
}

/// Encodes a string as a JSON string literal, which is also a valid TypeScript string literal.
fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn preview_failure(command: &str, message: String) -> NativePreviewResult {
    NativePreviewResult {
        launched: false,
        command: command.to_owned(),
        message,
        stdout: String::new(),
        stderr: String::new(),
        exit_code: None,
    }
}

/// How many modules of a game `perry compile` has got to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "desktop", derive(serde::Serialize))]
pub struct CompileProgress {
    pub reached: u32,
    pub total: u32,
}

/// Reads how many modules were started or finished from a line of `perry compile`. Such lines look like these:
///
/// ```text
/// [progress] heartbeat stage=codegen module=/main.ts name=main.ts visited=12/269 collected=269
/// [perry] codegen: modules finished 13/269 (5%; 1.0 min elapsed; ETA ~18.7 min)
/// ```
fn parse_compile_progress(line: &str) -> Option<CompileProgress> {
    // The first modules are the largest, so for a minute the compiler only tells of those it started.
    let (_, counts) = line
        .split_once("codegen: modules finished ")
        .or_else(|| line.split_once("heartbeat stage=codegen ")?.1.rsplit_once(" visited="))?;
    let (reached, total) = counts.split_whitespace().next()?.split_once('/')?;
    Some(CompileProgress { reached: reached.parse().ok()?, total: total.parse().ok()? })
}

/// Runs `perry compile` like `Command::output`, and tells `on_progress` how far it is while it runs.
fn run_compiler(cmd: &mut Command, mut on_progress: impl FnMut(CompileProgress)) -> std::io::Result<Output> {
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let mut stdout_pipe = child.stdout.take().expect("stdout is piped");
    let mut stderr_pipe = BufReader::new(child.stderr.take().expect("stderr is piped"));
    // Both pipes are drained at once, because the compiler stops when either is full.
    let stdout_reader = thread::spawn(move || {
        let mut stdout = Vec::new();
        stdout_pipe.read_to_end(&mut stdout).map(|_| stdout)
    });
    let mut stderr = Vec::new();
    let mut reached = 0;
    loop {
        let start = stderr.len();
        if stderr_pipe.read_until(b'\n', &mut stderr)? == 0 {
            break;
        }
        if let Some(progress) = parse_compile_progress(&String::from_utf8_lossy(&stderr[start..]))
            && progress.reached > reached
        {
            reached = progress.reached;
            on_progress(progress);
        }
    }
    let stdout = stdout_reader.join().map_err(|_| std::io::Error::other("the reader of stdout panicked"))??;
    Ok(Output { status: child.wait()?, stdout, stderr })
}

/// Turns a finished build step into `Ok(())` or a failure that carries everything the tool printed.
fn check_preview_step(
    command: &str,
    result: std::io::Result<Output>,
) -> Result<(), NativePreviewResult> {
    let out = result.map_err(|e| preview_failure(command, format!("Could not start `{command}`: {e}")))?;
    if out.status.success() {
        return Ok(());
    }
    Err(NativePreviewResult {
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        exit_code: out.status.code(),
        ..preview_failure(command, format!("`{command}` failed ({}).", out.status))
    })
}

/// Where a native game reads its `.pak` files.
enum PakSource {
    /// Files packed just now, for a run on this machine.
    Preview,
    /// The files of the last build, inside the executable.
    Embedded,
    /// The files of the last build, in the folder of the app.
    BesideApp,
}

/// What `scripts/stageNativeProject.mjs` prints.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct StagedProject {
    stage_dir: PathBuf,
    /// The compiler that the project names in `build.perryDir`.
    perry: Option<PathBuf>,
}

/// Runs `scripts/stageNativeProject.mjs`, which writes `.periberri/native-build/` with the project
/// and engine sources and the `main.ts` that `perry compile` builds.
fn stage_native_project(project_dir: &Path, target: &str, pak_source: PakSource) -> Result<StagedProject, NativePreviewResult> {
    let command = "node stageNativeProject.mjs";
    let build_os = if target.starts_with("ios") { "macos" } else { target };
    if matches!(build_os, "macos" | "windows" | "linux") && build_os != env::consts::OS {
        let message = format!("Games for {target} are built with a Studio that runs on {build_os}.");
        return Err(preview_failure(command, message));
    }
    // Without a compiler the installed app carries no compiled crates either, and Cargo cannot build them from its copy.
    if engine::is_bundled() && engine::bundled_perry().is_ok_and(|perry| perry.is_none()) {
        let message = "This installed Studio cannot build native games. Run the Studio from source instead.";
        return Err(preview_failure(command, message.to_owned()));
    }
    windows_sdk::require_for(target).map_err(|message| preview_failure(command, message))?;
    let mut cmd = engine::node_script("pkgs/app/scripts/stageNativeProject.mjs")
        .map_err(|message| preview_failure(command, message))?;
    cmd.arg(project_dir).arg(target).arg(match pak_source {
        PakSource::Preview => "preview",
        PakSource::Embedded => "embedded",
        PakSource::BesideApp => "beside",
    });
    let out = cmd.output().map_err(|e| preview_failure(command, format!("Could not start `{command}`: {e}")))?;
    let staged = serde_json::from_slice(&out.stdout);
    check_preview_step(command, Ok(out))?;
    staged.map_err(|e| preview_failure(command, format!("Could not read what `{command}` printed: {e}")))
}

/// Starts the compiled game and watches it for `PREVIEW_STARTUP_GRACE`.
/// Starts a compiled game. Its devtools take the `theme` of the Studio, which is `light` or `dark`.
fn start_preview_process(binary: &Path, preview_dir: &Path, theme: &str) -> NativePreviewResult {
    let command = binary.display().to_string();
    let stdout_path = preview_dir.join("stdout.log");
    let stderr_path = preview_dir.join("stderr.log");
    // Files rather than pipes, because the game outlives this call and nobody would drain a pipe.
    let (stdout, stderr) = match (fs::File::create(&stdout_path), fs::File::create(&stderr_path)) {
        (Ok(stdout), Ok(stderr)) => (stdout, stderr),
        (Err(e), _) | (_, Err(e)) => {
            return preview_failure(
                &command,
                format!("failed to create log files in {}: {e}", preview_dir.display()),
            );
        }
    };
    let mut child = match Command::new(binary)
        .env("PERIBERRI_STUDIO_THEME", theme)
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr)
        .spawn()
    {
        Ok(child) => child,
        Err(e) => return preview_failure(&command, format!("Could not start `{command}`: {e}")),
    };

    let deadline = Instant::now() + PREVIEW_STARTUP_GRACE;
    let exit_status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(100)),
            Ok(None) => break None,
            Err(e) => {
                return preview_failure(&command, format!("Could not observe `{command}`: {e}"));
            }
        }
    };
    let pid = child.id();
    let read_log = |path: &Path| {
        fs::read(path)
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .unwrap_or_default()
    };
    let result = NativePreviewResult {
        launched: exit_status.is_none(),
        command,
        message: match exit_status {
            Some(status) => format!("The game process exited right after starting ({status})."),
            None => format!("The game is running in its own window process (PID {pid})."),
        },
        stdout: read_log(&stdout_path),
        stderr: read_log(&stderr_path),
        exit_code: exit_status.and_then(|status| status.code()),
    };
    if exit_status.is_none() {
        // Reaps the process when the player closes the window.
        thread::spawn(move || child.wait());
    }
    result
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn sanitize_app_bundle_name(raw: &str, fallback_slug: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '\0'))
        .collect();
    let trimmed = cleaned.trim_matches('.');
    if trimmed.is_empty() {
        fallback_slug.to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn sanitize_bundle_id(raw: &str, fallback_slug: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' {
            out.push(ch);
        } else if ch == '_' || ch.is_whitespace() {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('.');
    if trimmed.is_empty() || !trimmed.contains('.') {
        format!("com.periberri.{}", fallback_slug.replace('_', "-"))
    } else {
        trimmed.to_owned()
    }
}

fn copy_pak_files_into(project_dir: &Path, dest_dir: &Path) -> Result<usize, String> {
    let dist_dir = project_dir.join("dist");
    let Ok(entries) = fs::read_dir(&dist_dir) else {
        return Ok(0);
    };
    let mut count = 0usize;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("pak") {
            if let Some(name) = p.file_name() {
                fs::copy(&p, dest_dir.join(name))
                    .map_err(|e| format!("failed to copy {}: {e}", p.display()))?;
                count += 1;
            }
        }
    }
    Ok(count)
}

fn stage_portable_bundle(
    project_dir: &Path,
    out_dir: &Path,
    embed_pak: bool,
) -> Result<String, String> {
    let manifest_src = project_dir.join("periberri.yaml");
    if manifest_src.is_file() {
        let _ = fs::copy(&manifest_src, out_dir.join("periberri.yaml"));
    }
    if !embed_pak {
        let copied = copy_pak_files_into(project_dir, out_dir)?;
        return Ok(format!(
            "Staged {copied} external .pak archive(s) into {}",
            out_dir.display()
        ));
    }
    Ok(String::new())
}

/// Whether a file is in a format that `build_icns_from_png` takes, going by its name.
fn is_app_icon_name(name: &str) -> bool {
    let extension = Path::new(name).extension().and_then(|s| s.to_str()).unwrap_or("");
    !name.starts_with('.') && ["png", "icns"].iter().any(|format| extension.eq_ignore_ascii_case(format))
}

/// Where the icon that a project names is. An absolute path stays as it is. `None` when the project names none.
fn resolve_app_icon_path(project_dir: &Path, icon_path: &str) -> Option<PathBuf> {
    match icon_path.trim() {
        "" => None,
        path => Some(project_dir.join(path)),
    }
}

/// The icon the project names, or the one of PeriBerri.
fn read_app_icon(project_dir: &Path, opts: &BundleOptions) -> Vec<u8> {
    opts.icon_path
        .as_deref()
        .and_then(|path| resolve_app_icon_path(project_dir, path))
        .and_then(|path| fs::read(path).ok())
        .unwrap_or_else(|| DEFAULT_APP_ICON_PNG.to_vec())
}

/// Whether two existing paths lead to one folder. Most disks of a Mac ignore the case of names.
fn is_same_folder(a: &Path, b: &Path) -> bool {
    matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// Runs a tool that comes with macOS, and returns what it printed as the error when it fails.
fn run_macos_tool(tool: &str, args: &[&std::ffi::OsStr]) -> Result<(), String> {
    let out = Command::new(tool)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("failed to start {tool}: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    // `plutil` explains itself on stdout.
    let printed = [out.stdout, out.stderr].concat();
    Err(format!("{tool} failed: {}", String::from_utf8_lossy(&printed).trim()))
}

/// File names of the icons that `Info.plist` of Perry refers to, and their widths in pixels.
const IOS_ICONS: [(&str, u32); 3] =
    [("AppIcon60x60@2x.png", 120), ("AppIcon60x60@3x.png", 180), ("AppIcon76x76@2x~ipad.png", 152)];

/// Limits how the player may turn an iPhone or an iPad. The `Info.plist` of Perry allows every orientation.
fn lock_ios_orientation(info_plist: &Path, orientation: ScreenOrientation) -> Result<(), String> {
    let allowed = match orientation {
        ScreenOrientation::Any => return Ok(()),
        ScreenOrientation::Portrait => r#"["UIInterfaceOrientationPortrait"]"#,
        ScreenOrientation::Landscape => r#"["UIInterfaceOrientationLandscapeLeft","UIInterfaceOrientationLandscapeRight"]"#,
    };
    for key in ["UISupportedInterfaceOrientations", "UISupportedInterfaceOrientations~ipad"] {
        run_macos_tool(
            "/usr/bin/plutil",
            &["-replace".as_ref(), key.as_ref(), "-json".as_ref(), allowed.as_ref(), info_plist.as_os_str()],
        )?;
    }
    Ok(())
}

/// Gives the `.app` that Perry wrote to `out_dir` the name, the icon and the `.pak` files of the game.
fn finish_ios_app_bundle(
    project_dir: &Path,
    out_dir: &Path,
    target: &str,
    executable_slug: &str,
    opts: &BundleOptions,
) -> Result<(PathBuf, String), String> {
    let app_display_name = sanitize_app_bundle_name(&opts.app_name, executable_slug);
    let app_dir = out_dir.join(format!("{app_display_name}.app"));
    let perry_app = out_dir.join(format!("{executable_slug}.app"));
    if app_dir != perry_app {
        if app_dir.exists() && !is_same_folder(&app_dir, &perry_app) {
            fs::remove_dir_all(&app_dir).map_err(|e| format!("failed to clean existing {}: {e}", app_dir.display()))?;
        }
        fs::rename(&perry_app, &app_dir).map_err(|e| format!("failed to rename {}: {e}", perry_app.display()))?;
    }

    let info_plist = app_dir.join("Info.plist");
    let bundle_id = sanitize_bundle_id(&opts.bundle_id, executable_slug);
    let version = match opts.version.trim() {
        "" => "0.1.0",
        version => version,
    };
    for (key, value) in [
        ("CFBundleIdentifier", bundle_id.as_str()),
        ("CFBundleName", &app_display_name),
        ("CFBundleDisplayName", &app_display_name),
        ("CFBundleShortVersionString", version),
        ("CFBundleVersion", version),
    ] {
        run_macos_tool(
            "/usr/bin/plutil",
            &["-replace".as_ref(), key.as_ref(), "-string".as_ref(), value.as_ref(), info_plist.as_os_str()],
        )?;
    }
    lock_ios_orientation(&info_plist, opts.orientation)?;
    // Perry says in every app that it uses the camera and the microphone, and names an icon in a catalog it does not
    // write. A version of Perry that leaves these out is fine too.
    for key in ["NSCameraUsageDescription", "NSMicrophoneUsageDescription", "CFBundleIconName"] {
        let _ = run_macos_tool("/usr/bin/plutil", &["-remove".as_ref(), key.as_ref(), info_plist.as_os_str()]);
    }

    let icon = out_dir.join("AppIcon.png");
    atomic_write_file(&icon, &read_app_icon(project_dir, opts)).map_err(|e| format!("failed to write the icon: {e}"))?;
    for (name, width) in IOS_ICONS {
        let width = width.to_string();
        run_macos_tool(
            "/usr/bin/sips",
            &[
                "-s".as_ref(), "format".as_ref(), "png".as_ref(),
                "-z".as_ref(), width.as_ref(), width.as_ref(),
                icon.as_os_str(), "--out".as_ref(), app_dir.join(name).as_os_str(),
            ],
        )?;
    }
    fs::remove_file(&icon).map_err(|e| format!("failed to remove {}: {e}", icon.display()))?;

    engine::copy_notices(&app_dir)?;
    let copied = copy_pak_files_into(project_dir, &app_dir)?;
    let mut notes = format!("Copied {copied} .pak archive(s) into {}\n", app_dir.display());
    if target == "ios" {
        // Matches `--march` in `ios_sdk.rs`. The App Store then offers the game only to devices that can run it.
        run_macos_tool(
            "/usr/bin/plutil",
            &[
                "-replace".as_ref(), "UIRequiredDeviceCapabilities".as_ref(), "-json".as_ref(),
                r#"["arm64","metal","iphone-ipad-minimum-performance-a12"]"#.as_ref(), info_plist.as_os_str(),
            ],
        )?;
        notes.push_str("The app is not signed. Sign it with your own certificate before you install it on a device.\n");
    }
    Ok((app_dir, notes))
}

fn assemble_macos_app_bundle(
    project_dir: &Path,
    compiled_binary: &Path,
    executable_slug: &str,
    embed_pak: bool,
    opts: &BundleOptions,
) -> Result<(PathBuf, String), String> {
    if !compiled_binary.is_file() {
        return Err(format!(
            "compiled binary missing at {}",
            compiled_binary.display()
        ));
    }

    let app_display_name = sanitize_app_bundle_name(&opts.app_name, executable_slug);
    let bundle_id = sanitize_bundle_id(&opts.bundle_id, executable_slug);
    let version = if opts.version.trim().is_empty() {
        "0.1.0"
    } else {
        opts.version.trim()
    };

    let macos_out_dir = project_dir.join("dist").join("macos");
    let app_dir = macos_out_dir.join(format!("{app_display_name}.app"));
    if app_dir.exists() {
        fs::remove_dir_all(&app_dir)
            .map_err(|e| format!("failed to clean existing {}: {e}", app_dir.display()))?;
    }

    let contents_dir = app_dir.join("Contents");
    let macos_bin_dir = contents_dir.join("MacOS");
    let resources_dir = contents_dir.join("Resources");
    fs::create_dir_all(&macos_bin_dir)
        .map_err(|e| format!("failed to create {}: {e}", macos_bin_dir.display()))?;
    fs::create_dir_all(&resources_dir)
        .map_err(|e| format!("failed to create {}: {e}", resources_dir.display()))?;
    engine::copy_notices(&resources_dir)?;

    // 1. Move executable into Contents/MacOS/<slug> and ensure 0755 permissions
    let dest_bin = macos_bin_dir.join(executable_slug);
    fs::copy(compiled_binary, &dest_bin)
        .map_err(|e| format!("failed to copy binary into .app bundle: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(&dest_bin) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = fs::set_permissions(&dest_bin, perms);
        }
    }
    let _ = fs::remove_file(compiled_binary);
    let perry_temp_app = compiled_binary.with_extension("app");
    if perry_temp_app.is_dir() && !is_same_folder(&perry_temp_app, &app_dir) {
        let _ = fs::remove_dir_all(&perry_temp_app);
    }

    // 2. Write Contents/PkgInfo and Contents/Info.plist
    atomic_write_file(&contents_dir.join("PkgInfo"), b"APPL????")
        .map_err(|e| format!("failed to write PkgInfo: {e}"))?;

    let info_plist = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n\
         <dict>\n\
           <key>CFBundleDevelopmentRegion</key>\n\
           <string>en</string>\n\
           <key>CFBundleDisplayName</key>\n\
           <string>{display}</string>\n\
           <key>CFBundleExecutable</key>\n\
           <string>{exe}</string>\n\
           <key>CFBundleIconFile</key>\n\
           <string>AppIcon</string>\n\
           <key>CFBundleIdentifier</key>\n\
           <string>{bundle_id}</string>\n\
           <key>CFBundleInfoDictionaryVersion</key>\n\
           <string>6.0</string>\n\
           <key>CFBundleName</key>\n\
           <string>{display}</string>\n\
           <key>CFBundlePackageType</key>\n\
           <string>APPL</string>\n\
           <key>CFBundleShortVersionString</key>\n\
           <string>{ver}</string>\n\
           <key>CFBundleVersion</key>\n\
           <string>{ver}</string>\n\
           <key>LSMinimumSystemVersion</key>\n\
           <string>13.0</string>\n\
           <key>NSHighResolutionCapable</key>\n\
           <true/>\n\
           <key>NSSupportsAutomaticGraphicsSwitching</key>\n\
           <true/>\n\
         </dict>\n\
         </plist>\n",
        display = xml_escape(&app_display_name),
        exe = xml_escape(executable_slug),
        bundle_id = xml_escape(&bundle_id),
        ver = xml_escape(version),
    );
    atomic_write_file(&contents_dir.join("Info.plist"), info_plist.as_bytes())
        .map_err(|e| format!("failed to write Info.plist: {e}"))?;

    // 3. Write Contents/Resources/AppIcon.icns (from custom icon or default PNG)
    let icns_bytes = build_icns_from_png(&read_app_icon(project_dir, opts));
    atomic_write_file(&resources_dir.join("AppIcon.icns"), &icns_bytes)
        .map_err(|e| format!("failed to write AppIcon.icns: {e}"))?;

    // 4. Copy periberri.yaml & external .pak archives
    let manifest_src = project_dir.join("periberri.yaml");
    if manifest_src.is_file() {
        let _ = fs::copy(&manifest_src, resources_dir.join("periberri.yaml"));
    }
    let mut notes = format!("Packaged macOS bundle: {}\n", app_dir.display());
    if !embed_pak {
        let copied = copy_pak_files_into(project_dir, &resources_dir)?;
        notes.push_str(&format!(
            "Copied {copied} .pak archive(s) into Contents/Resources/\n"
        ));
    }

    // 5. Sign the .app bundle on macOS (`-` ad-hoc signature by default so Apple Silicon runs it cleanly)
    #[cfg(target_os = "macos")]
    {
        let sign_id = opts
            .macos_sign_identity
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("-");
        let sign_out = Command::new("/usr/bin/codesign")
            .args(["--force", "--deep", "--sign", sign_id])
            .arg(&app_dir)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("failed to invoke codesign: {e}"))?;
        if !sign_out.status.success() {
            let err_msg = String::from_utf8_lossy(&sign_out.stderr);
            return Err(format!("codesign failed for {}: {}", app_dir.display(), err_msg.trim()));
        }
        notes.push_str(&format!("Signed bundle (identity: {sign_id})\n"));
    }

    Ok((app_dir, notes))
}

/// Removes the folders above `removed` that are left empty, up to the project folder itself.
fn remove_empty_folders_above(project_dir: &Path, removed: &Path) {
    let mut folder = removed.parent();
    while let Some(dir) = folder {
        if dir == project_dir || !dir.starts_with(project_dir) || fs::remove_dir(dir).is_err() {
            break;
        }
        folder = dir.parent();
    }
}

fn validate_relative_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim().trim_start_matches('/');
    if trimmed.is_empty() {
        return Err("empty relative path".to_owned());
    }
    let path = Path::new(trimmed);
    let mut clean = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            _ => {
                return Err(format!("disallowed path component in '{raw}'"));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err("empty normalized path".to_owned());
    }
    Ok(clean)
}

/// Folders that Studio leaves out of a project: tools and builds fill them.
fn is_skipped_folder(name: &str) -> bool {
    matches!(
        name,
        "node_modules" | "dist" | "target" | ".git" | ".periberri" | ".periberri-studio"
    )
}

/// The length in bytes from which a file that is not of the project's own formats is not read as text.
const MAX_TEXT_BYTES: u64 = 1024 * 1024;

/// Whether the file called `name` is read to see if it is text. Large files of other formats are not.
fn may_be_text(name: &str) -> bool {
    let ext = Path::new(name).extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let is_binary = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "icns" | "ico" | "psd" | "ptex" | "wav" | "mp3" | "ogg" | "m4a" | "flac"
            | "mp4" | "mov" | "webm" | "glb" | "vrm" | "vrma" | "fbx" | "blend" | "ttf" | "otf" | "ttc" | "woff" | "woff2"
            | "wasm" | "pak" | "zip" | "gz" | "pdf"
    );
    // A save and a copy write the file under such a name first.
    let is_unfinished = name.starts_with('.') && matches!(ext.as_str(), "tmp" | "copying");
    !is_binary && !is_unfinished && !matches!(name, ".DS_Store" | "package-lock.json" | "tsconfig.tsbuildinfo")
}

/// The text in the file called `name` at `path`, or `None` for a file that is not edited as text. Fails when a file of the
/// project's own formats cannot be read as text. `readProjectText` in `projectFileRules.ts` decides the same.
fn read_project_text(path: &Path, name: &str) -> std::io::Result<Option<String>> {
    if !may_be_text(name) {
        return Ok(None);
    }
    if [".json", ".yaml", ".pbtalk", ".ts", ".tsx", ".ftl"].iter().any(|end| name.ends_with(end)) {
        return fs::read_to_string(path).map(Some);
    }
    if fs::metadata(path)?.len() > MAX_TEXT_BYTES {
        return Ok(None);
    }
    Ok(fs::read_to_string(path).ok().filter(|text| !text.contains('\0')))
}

/// Calls `visit` with the path and the name of every file in `folder` and below, except in skipped folders.
fn visit_project_files(folder: &Path, visit: &mut dyn FnMut(&Path, &str)) -> Result<(), String> {
    let entries = fs::read_dir(folder)
        .map_err(|e| format!("failed to read directory {}: {e}", folder.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if path.is_file() {
            visit(&path, name);
        } else if path.is_dir() && !is_skipped_folder(name) {
            visit_project_files(&path, visit)?;
        }
    }
    Ok(())
}

/// `path` from the folder of the project, with slashes on every system.
fn project_relative_path(project_dir: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(project_dir).ok()?;
    Some(relative.to_string_lossy().replace('\\', "/"))
}

/// Adds the file `source`, or every file in the folder `source`, to `copies` by the path it gets. Links to folders are
/// refused, since they can lead back to a folder above.
fn list_copies(source: &Path, target: &Path, copies: &mut BTreeMap<PathBuf, PathBuf>) -> Result<(), String> {
    if !source.is_dir() {
        return match copies.insert(target.to_path_buf(), source.to_path_buf()) {
            Some(other) => Err(format!("{} and {} have the same name", other.display(), source.display())),
            None => Ok(()),
        };
    }
    if source.is_symlink() {
        return Err(format!("{} is a link to a folder", source.display()));
    }
    let entries = fs::read_dir(source).map_err(|e| format!("failed to read directory {}: {e}", source.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("failed to read directory {}: {e}", source.display()))?;
        // Finder writes it into every folder it shows.
        if entry.file_name() != ".DS_Store" {
            list_copies(&entry.path(), &target.join(entry.file_name()), copies)?;
        }
    }
    Ok(())
}

/// Copies one file. A copy that fails halfway leaves the file that was at `target` as it is.
fn copy_file(source: &Path, target: &Path) -> std::io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut name = OsString::from(".");
    name.push(target.file_name().unwrap_or_default());
    name.push(".copying");
    let unfinished = target.with_file_name(name);
    let result = fs::copy(source, &unfinished).and_then(|_| fs::rename(&unfinished, target));
    if result.is_err() {
        let _ = fs::remove_file(&unfinished);
    }
    result
}

/// Reads the text files of the project into `out`, and names those that could not be read.
fn collect_project_text_files(root: &Path, out: &mut ProjectDiskState) -> Result<(), String> {
    visit_project_files(root, &mut |path, name| {
        let Some(relative) = project_relative_path(root, path) else {
            return;
        };
        match read_project_text(path, name) {
            Ok(Some(content)) => out.files.push(ProjectTextEntry { path: relative, content }),
            Ok(None) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => out.unreadable.push(relative),
        }
    })
}

fn snapshot_dir(project_dir: &Path, safe_level: &str) -> PathBuf {
    project_dir
        .join(".periberri")
        .join("snapshots")
        .join(safe_level)
}

fn sanitize_segment(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if ch.is_whitespace() {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_ascii_lowercase();
    if trimmed.is_empty() {
        "periberri-game".to_owned()
    } else {
        trimmed
    }
}

fn parse_snapshot_timestamp(stem: &str) -> Option<u64> {
    let rest = stem.strip_prefix("snap_")?;
    let ts_part = rest.split('_').next()?;
    ts_part.parse::<u64>().ok()
}

/// Builds an augmented search path list so macOS GUI / Tauri apps find user CLI tools
/// installed in `~/.volta/bin`, `~/.cargo/bin`, `~/.local/bin`, Homebrew, etc.
fn augmented_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE")) {
        let home_dir = PathBuf::from(&home);
        for rel in [".volta/bin", ".cargo/bin", ".local/bin"] {
            let candidate = home_dir.join(rel);
            if candidate.is_dir() {
                dirs.push(candidate);
            }
        }
    }
    for sys in ["/opt/homebrew/bin", "/usr/local/bin"] {
        let p = PathBuf::from(sys);
        if p.is_dir() && !dirs.contains(&p) {
            dirs.push(p);
        }
    }
    if let Some(existing) = env::var_os("PATH") {
        for p in env::split_paths(&existing) {
            if !p.as_os_str().is_empty() && !dirs.contains(&p) {
                dirs.push(p);
            }
        }
    }
    dirs
}

fn augmented_path_os_string() -> OsString {
    let dirs = augmented_search_dirs();
    env::join_paths(dirs).unwrap_or_else(|_| env::var_os("PATH").unwrap_or_default())
}

fn resolve_binary(bin: &str) -> PathBuf {
    let exe_name = if cfg!(windows) && !bin.ends_with(".exe") {
        format!("{bin}.exe")
    } else {
        bin.to_owned()
    };
    for dir in augmented_search_dirs() {
        let candidate = dir.join(&exe_name);
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from(bin)
}

fn configure_tool_command(cmd: &mut Command) {
    cmd.stdin(Stdio::null())
        .env("PATH", augmented_path_os_string())
        .env("CI", "1")
        .env("DO_NOT_TRACK", "1")
        .env("NO_COLOR", "1");

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        // Without this flag each tool flashes a console window.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    #[cfg(target_os = "macos")]
    {
        let clt = Path::new("/Library/Developer/CommandLineTools");
        if env::var_os("DEVELOPER_DIR").is_none()
            && fs::read_link("/var/db/xcode_select_link").is_err()
            && clt.is_dir()
        {
            cmd.env("DEVELOPER_DIR", clt);
        }
        let sdk = clt.join("SDKs/MacOSX.sdk");
        if env::var_os("SDKROOT").is_none()
            && fs::read_link("/var/db/xcode_select_link").is_err()
            && sdk.is_dir()
        {
            cmd.env("SDKROOT", sdk);
        }
    }
}

fn probe_binary(id: &str, binary: &Path, label: &str, missing_hint: &str) -> ToolCheck {
    let mut cmd = Command::new(binary);
    configure_tool_command(&mut cmd);
    cmd.arg("--version");

    match cmd.output() {
        Ok(output) if output.status.success() => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let first_line = stdout
                .lines()
                .next()
                .unwrap_or("installed")
                .trim()
                .to_owned();
            ToolCheck {
                links: Vec::new(),
                id: id.to_owned(),
                label: label.to_owned(),
                status: CheckStatus::Ok,
                version: Some(first_line),
                detail: binary.to_string_lossy().into_owned(),
            }
        }
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            ToolCheck {
                links: Vec::new(),
                id: id.to_owned(),
                label: label.to_owned(),
                status: CheckStatus::Warning,
                version: None,
                detail: format!("Exited with error: {}", stderr.trim()),
            }
        }
        Err(_) => ToolCheck {
            links: Vec::new(),
            id: id.to_owned(),
            label: label.to_owned(),
            status: CheckStatus::Missing,
            version: None,
            detail: missing_hint.to_owned(),
        },
    }
}

#[cfg(feature = "desktop")]
mod tauri_ipc {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicU64, Ordering};

    use percent_encoding::percent_decode_str;
    use tauri::Emitter;
    use tauri::http::{Request, Response, StatusCode, header};
    use tauri::utils::mime_type::MimeType;
    use tauri_plugin_dialog::DialogExt;

    use super::{
        BuildMode, BundleOptions, CopyOutcome, DoctorReport, NativePreviewResult, PerryBuildOutput, PreviewBundleOutput,
        ProjectAssetList, ProjectDiskState, ProjectIconList, ProjectTestOutput, ProjectTextEntry, ScriptOutput,
        SnapshotRecord, WorkspaceInfo, commands,
        project_watch::{ProjectWatch, watch_project},
        resolve_app_icon_path, windows_sdk,
    };

    /// URL scheme that the preview page and Studio read the assets of the project through.
    pub const ASSET_SCHEME: &str = "project-asset";

    /// The project last previewed or listed, the only one `serve_project_asset` reads from.
    static SERVED_PROJECT: Mutex<Option<PathBuf>> = Mutex::new(None);

    pub fn serve_project_asset(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
        let name = percent_decode_str(request.uri().path().trim_start_matches('/')).decode_utf8_lossy();
        let project = SERVED_PROJECT.lock().ok().and_then(|dir| dir.clone());
        let data = project.and_then(|dir| match request.uri().query() {
            Some("icon") => commands::read_project_icon(&dir, &name),
            _ => commands::read_project_asset(&dir, &name),
        });
        let mime = data.as_ref().map(|data| MimeType::parse(data, &name));
        let mut response = Response::new(data.unwrap_or_default());
        let headers = response.headers_mut();
        // The preview page has the origin of the Studio, not of this scheme.
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, header::HeaderValue::from_static("*"));
        headers.insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
        match mime.and_then(|mime| mime.parse().ok()) {
            Some(mime) => {
                headers.insert(header::CONTENT_TYPE, mime);
            }
            None => *response.status_mut() = StatusCode::NOT_FOUND,
        }
        response
    }

    /// Makes `serve_project_asset` read from `project_dir`, and returns the address it answers at.
    fn serve_assets_of(project_dir: &str) -> String {
        if let Ok(mut served) = SERVED_PROJECT.lock() {
            *served = Some(PathBuf::from(project_dir));
        }
        // Windows serves custom schemes under an http address.
        if cfg!(windows) {
            format!("http://{ASSET_SCHEME}.localhost/")
        } else {
            format!("{ASSET_SCHEME}://localhost/")
        }
    }

    #[tauri::command]
    pub async fn list_project_assets(project_dir: String) -> Result<ProjectAssetList, String> {
        tauri::async_runtime::spawn_blocking(move || ProjectAssetList {
            base_url: serve_assets_of(&project_dir),
            files: commands::list_project_assets(Path::new(&project_dir)),
        })
        .await
        .map_err(|e| format!("asset list task join error: {e}"))
    }

    #[tauri::command]
    pub async fn list_project_files(project_dir: String) -> Result<Vec<String>, String> {
        tauri::async_runtime::spawn_blocking(move || commands::list_project_files(Path::new(&project_dir)))
            .await
            .map_err(|e| format!("file list task join error: {e}"))?
    }

    #[tauri::command]
    pub async fn copy_into_project(
        project_dir: String,
        sources: Vec<PathBuf>,
        folder: String,
        unsaved: Vec<String>,
        replace: bool,
    ) -> Result<CopyOutcome, String> {
        tauri::async_runtime::spawn_blocking(move || {
            commands::copy_into_project(Path::new(&project_dir), &sources, &folder, &unsaved, replace)
        })
        .await
        .map_err(|e| format!("copy task join error: {e}"))?
    }

    #[tauri::command]
    pub async fn list_project_icons(project_dir: String, current: String) -> Result<ProjectIconList, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let dir = Path::new(&project_dir);
            Ok(ProjectIconList {
                files: commands::list_project_icons(dir)?,
                current_exists: resolve_app_icon_path(dir, &current).is_some_and(|path| path.is_file()),
                base_url: serve_assets_of(&project_dir),
            })
        })
        .await
        .map_err(|e| format!("icon list task join error: {e}"))?
    }

    #[tauri::command]
    pub async fn workspace_info() -> Result<WorkspaceInfo, String> {
        tauri::async_runtime::spawn_blocking(commands::workspace_info)
            .await
            .map_err(|e| format!("workspace info task join error: {e}"))
    }

    #[tauri::command]
    pub fn materialize_project(project_dir: String, files: Vec<ProjectTextEntry>) -> Result<(), String> {
        commands::materialize_project(Path::new(&project_dir), &files)
    }

    /// Opens the system's dialog for choosing a folder. Returns `None` when the user cancels.
    #[tauri::command]
    pub async fn choose_folder(window: tauri::WebviewWindow, start_in: String) -> Option<String> {
        let mut dialog = window.dialog().file().set_parent(&window);
        if Path::new(&start_in).is_dir() {
            dialog = dialog.set_directory(start_in);
        }
        let folder = dialog.blocking_pick_folder()?.into_path().ok()?;
        Some(folder.to_string_lossy().into_owned())
    }

    /// Opens the system's dialog for choosing a file whose name ends with one of `formats`, such as `.png`. Returns `None`
    /// when the user cancels.
    #[tauri::command]
    pub async fn choose_file(window: tauri::WebviewWindow, formats: Vec<String>) -> Option<String> {
        let extensions: Vec<_> = formats.iter().map(|format| format.trim_start_matches('.')).collect();
        let dialog = window.dialog().file().set_parent(&window).add_filter(formats.join(", "), &extensions);
        let file = dialog.blocking_pick_file()?.into_path().ok()?;
        Some(file.to_string_lossy().into_owned())
    }

    #[tauri::command]
    pub fn read_project_dir(project_dir: String) -> Result<Vec<ProjectTextEntry>, String> {
        commands::read_project_dir(Path::new(&project_dir))
    }

    #[tauri::command]
    pub async fn read_project_disk(project_dir: String) -> Result<ProjectDiskState, String> {
        tauri::async_runtime::spawn_blocking(move || commands::read_project_disk(Path::new(&project_dir)))
            .await
            .map_err(|e| format!("project read task join error: {e}"))?
    }

    /// Event the window gets after files of the watched project changed.
    const PROJECT_CHANGED: &str = "project-changed";

    /// The watch of the open project, with the number that stops it.
    static PROJECT_WATCH: Mutex<Option<(u64, ProjectWatch)>> = Mutex::new(None);
    static NEXT_WATCH: AtomicU64 = AtomicU64::new(1);

    /// Watches `project_dir` in place of the project watched before. Returns the number that `unwatch_project` takes.
    #[tauri::command]
    pub async fn watch_project_dir(window: tauri::WebviewWindow, project_dir: String) -> Result<u64, String> {
        let watch = watch_project(Path::new(&project_dir), move || {
            let _ = window.emit(PROJECT_CHANGED, ());
        })?;
        let id = NEXT_WATCH.fetch_add(1, Ordering::Relaxed);
        *PROJECT_WATCH.lock().map_err(|e| e.to_string())? = Some((id, watch));
        Ok(id)
    }

    /// Stops the watch `id`. A newer one stays, since the page may stop the old one after it started the next.
    #[tauri::command]
    pub async fn unwatch_project(id: u64) -> Result<(), String> {
        PROJECT_WATCH.lock().map_err(|e| e.to_string())?.take_if(|(current, _)| *current == id);
        Ok(())
    }

    #[tauri::command]
    pub fn save_project_file(path: String, content: String, expected: Option<String>) -> Result<usize, String> {
        commands::save_project_file(Path::new(&path), &content, expected.as_deref())
    }

    #[tauri::command]
    pub fn rename_project_path(project_dir: String, from: String, to: String) -> Result<(), String> {
        commands::rename_project_path(Path::new(&project_dir), &from, &to)
    }

    #[tauri::command]
    pub fn delete_project_file(project_dir: String, path: String) -> Result<(), String> {
        commands::delete_project_file(Path::new(&project_dir), &path)
    }

    #[tauri::command]
    pub async fn build_project_dir(
        project_dir: String,
        pak_key: Option<String>,
    ) -> Result<ScriptOutput, String> {
        tauri::async_runtime::spawn_blocking(move || {
            commands::build_project_dir(Path::new(&project_dir), pak_key.as_deref(), BuildMode::Release)
        })
        .await
        .map_err(|e| format!("project build task join error: {e}"))
    }

    #[tauri::command]
    pub async fn run_project_tests(project_dir: String, path: String) -> Result<ProjectTestOutput, String> {
        tauri::async_runtime::spawn_blocking(move || commands::run_project_tests(Path::new(&project_dir), &path))
            .await
            .map_err(|e| format!("project test task join error: {e}"))
    }

    #[tauri::command]
    pub fn save_level_snapshot(
        project_dir: String,
        level_name: String,
        label: String,
        json_payload: String,
    ) -> Result<SnapshotRecord, String> {
        commands::save_level_snapshot(Path::new(&project_dir), &level_name, &label, &json_payload)
    }

    #[tauri::command]
    pub async fn run_perry_doctor() -> Result<DoctorReport, String> {
        tauri::async_runtime::spawn_blocking(commands::run_perry_doctor)
            .await
            .map_err(|e| format!("doctor task join error: {e}"))
    }

    /// Event the window gets while `perry compile` works on a game for Run Native.
    const NATIVE_COMPILE_PROGRESS: &str = "native-compile-progress";

    #[tauri::command]
    pub async fn launch_native_preview(
        window: tauri::WebviewWindow,
        project_dir: String,
        app_name: String,
        theme: String,
    ) -> Result<NativePreviewResult, String> {
        tauri::async_runtime::spawn_blocking(move || {
            commands::launch_native_preview(Path::new(&project_dir), &app_name, &theme, |progress| {
                let _ = window.emit(NATIVE_COMPILE_PROGRESS, progress);
            })
        })
        .await
        .map_err(|e| format!("native preview task join error: {e}"))
    }

    /// Opens a page that a missing tool links to in the browser. Other addresses are refused.
    #[tauri::command]
    pub fn open_help_link(url: String) -> Result<(), String> {
        let Some(link) = windows_sdk::links().into_iter().find(|link| link.url == url) else {
            return Err(format!("{url} is not a help page of the Studio"));
        };
        let opener = match std::env::consts::OS {
            "windows" => "explorer",
            "macos" => "open",
            _ => "xdg-open",
        };
        std::process::Command::new(opener)
            .arg(link.url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("could not open the browser: {e}"))
    }

    #[tauri::command]
    pub fn set_cursor_lock(
        window: tauri::WebviewWindow,
        locked: bool,
        center_x: Option<f64>,
        center_y: Option<f64>,
    ) -> Result<bool, String> {
        if locked {
            if let (Some(x), Some(y)) = (center_x, center_y) {
                let _ = window.set_cursor_position(tauri::LogicalPosition::new(x, y));
            }
            let grabbed = window.set_cursor_grab(true).is_ok();
            let _ = window.set_cursor_visible(false);
            Ok(grabbed)
        } else {
            let _ = window.set_cursor_grab(false);
            let _ = window.set_cursor_visible(true);
            Ok(false)
        }
    }

    #[tauri::command]
    pub async fn bundle_project_preview(
        project_dir: String,
        entry_script: Option<String>,
        overlay_files: Vec<ProjectTextEntry>,
    ) -> Result<PreviewBundleOutput, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let mut bundle = commands::bundle_project_preview(
                &project_dir,
                entry_script.as_deref(),
                &overlay_files,
            );
            let base_url = serve_assets_of(&project_dir);
            let base = format!("<head><script>window.__PERIBERRI_ASSET_BASE__ = \"{base_url}\";</script>");
            bundle.html = bundle.html.replacen("<head>", &base, 1);
            bundle
        })
        .await
        .map_err(|e| format!("preview bundle task join error: {e}"))
    }

    #[tauri::command]
    pub async fn bundle_ui_layers(request: String) -> Result<String, String> {
        tauri::async_runtime::spawn_blocking(move || commands::bundle_ui_layers(&request))
            .await
            .map_err(|e| format!("UI layer bundle task join error: {e}"))?
    }

    #[tauri::command]
    pub async fn run_perry_compile(
        project_dir: String,
        app_slug: String,
        target: String,
        embed_pak: bool,
        enable_steam: bool,
        bundle: Option<BundleOptions>,
    ) -> Result<PerryBuildOutput, String> {
        tauri::async_runtime::spawn_blocking(move || {
            commands::run_perry_compile(
                Path::new(&project_dir),
                &app_slug,
                &target,
                BuildMode::Release,
                embed_pak,
                enable_steam,
                bundle.as_ref(),
            )
        })
        .await
        .map_err(|e| format!("compile task join error: {e}"))
    }
}

/// Entrypoint invoked by `src/main.rs`. Launches the Tauri v2 desktop window when `desktop` is enabled.
pub fn run() {
    #[cfg(feature = "desktop")]
    {
        use tauri::Manager;

        tauri::Builder::default()
            .plugin(tauri_plugin_dialog::init())
            .setup(|app| {
                let paths = app.path();
                engine::use_bundled_engine(paths.resource_dir()?, &paths.app_local_data_dir()?);
                Ok(())
            })
            .register_asynchronous_uri_scheme_protocol(tauri_ipc::ASSET_SCHEME, |_ctx, request, responder| {
                std::thread::spawn(move || responder.respond(tauri_ipc::serve_project_asset(&request)));
            })
            .invoke_handler(tauri::generate_handler![
                tauri_ipc::workspace_info,
                tauri_ipc::materialize_project,
                tauri_ipc::choose_folder,
                tauri_ipc::choose_file,
                tauri_ipc::read_project_dir,
                tauri_ipc::list_project_assets,
                tauri_ipc::read_project_disk,
                tauri_ipc::watch_project_dir,
                tauri_ipc::unwatch_project,
                tauri_ipc::save_project_file,
                tauri_ipc::list_project_icons,
                tauri_ipc::list_project_files,
                tauri_ipc::copy_into_project,
                tauri_ipc::rename_project_path,
                tauri_ipc::delete_project_file,
                tauri_ipc::build_project_dir,
                tauri_ipc::run_project_tests,
                tauri_ipc::save_level_snapshot,
                tauri_ipc::run_perry_doctor,
                tauri_ipc::launch_native_preview,
                tauri_ipc::set_cursor_lock,
                tauri_ipc::bundle_project_preview,
                tauri_ipc::bundle_ui_layers,
                tauri_ipc::run_perry_compile,
                tauri_ipc::open_help_link,
            ])
            .run(tauri::generate_context!())
            .expect("error while running PeriBerri Studio Tauri application");
    }

    #[cfg(not(feature = "desktop"))]
    {
        let report = commands::run_perry_doctor();
        let ok_count = report
            .checks
            .iter()
            .filter(|c| c.status == CheckStatus::Ok)
            .count();
        println!(
            "PeriBerri Studio headless backend ready on {}/{} ({}/{} toolchain checks OK)",
            report.host_os,
            report.host_arch,
            ok_count,
            report.checks.len()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use periberri_fs::{PakReader, hash_asset_id};

    #[test]
    fn renames_and_deletes_inside_the_project_only() {
        let tmp = env::temp_dir().join(format!("periberri_studio_file_ops_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("scripts/ai")).unwrap();
        fs::write(tmp.join("scripts/ai/bot.ts"), "export {};").unwrap();
        fs::write(tmp.join("scripts/main.ts"), "export {};").unwrap();

        commands::rename_project_path(&tmp, "scripts/ai/bot.ts", "src/bots/bot.ts").expect("rename a file");
        assert!(tmp.join("src/bots/bot.ts").is_file());
        assert!(!tmp.join("scripts/ai").exists(), "the emptied folder goes too");
        assert!(tmp.join("scripts").is_dir(), "a folder that still has files stays");

        commands::rename_project_path(&tmp, "src", "code").expect("rename a folder");
        assert!(tmp.join("code/bots/bot.ts").is_file());
        assert!(commands::rename_project_path(&tmp, "scripts/main.ts", "code/bots/bot.ts").is_err());
        commands::rename_project_path(&tmp, "scripts/unsaved.ts", "scripts/other.ts").expect("not on disk yet");

        commands::delete_project_file(&tmp, "code/bots/bot.ts").expect("delete a file");
        assert!(!tmp.join("code").exists());
        commands::delete_project_file(&tmp, "scripts/unsaved.ts").expect("not on disk yet");

        assert!(commands::delete_project_file(&tmp, "../outside.ts").is_err());
        commands::delete_project_file(&tmp, "/etc/hosts").expect("a leading slash stays inside the project");
        assert!(Path::new("/etc/hosts").exists());
        assert!(commands::rename_project_path(&tmp, "scripts/main.ts", "../main.ts").is_err());
        assert!(tmp.join("scripts/main.ts").is_file());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn atomic_save_materialize_and_level_snapshot_roundtrip() {
        let tmp = env::temp_dir().join(format!("periberri_studio_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);

        let files = [
            ProjectTextEntry {
                path: "periberri.yaml".to_owned(),
                content: "name: Rainy Afterschool\n".to_owned(),
            },
            ProjectTextEntry {
                path: "scenarios/ch01_rain.pbtalk".to_owned(),
                content: "@scene ch01_rain, title=\"Chapter 1\"\nHello world #id:p01_001\n"
                    .to_owned(),
            },
        ];
        fs::create_dir_all(tmp.join(".git")).expect("make a hidden folder");
        commands::materialize_project(&tmp, &files).expect("materialize project");
        // A new project never writes over the files of another.
        assert_eq!(commands::materialize_project(&tmp, &files), Err("folder-not-empty".to_owned()));

        let loaded = commands::read_project_dir(&tmp).expect("read project dir");
        assert_eq!(loaded.len(), 2);

        let snap = commands::save_level_snapshot(
            &tmp,
            "corridor",
            "initial",
            r#"{"terrainPoints":[{"id":"tp1","height":2.5}]}"#,
        )
        .expect("save snapshot");
        assert_eq!(snap.level_name, "corridor");

        let list = commands::list_level_snapshots(&tmp, "corridor").expect("list snapshots");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, snap.id);

        let restored =
            commands::restore_level_snapshot(&tmp, "corridor", &snap.id).expect("restore");
        assert!(restored.contains("\"height\":2.5"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn a_save_never_overwrites_what_another_program_wrote() {
        let tmp = env::temp_dir().join(format!("periberri_save_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let file = tmp.join("scripts/main.ts");
        let save = |content: &str, expected: Option<&str>| commands::save_project_file(&file, content, expected);
        let on_disk = || fs::read_to_string(&file).unwrap();

        save("one", None).expect("a new file");
        save("two", Some("one")).expect("a file as Studio last saw it");
        fs::write(&file, "theirs").unwrap();
        assert_eq!(save("mine", Some("two")), Err("changed-on-disk".to_owned()));
        assert_eq!(save("mine", None), Err("changed-on-disk".to_owned()));
        assert_eq!(on_disk(), "theirs");
        save("theirs", Some("two")).expect("both wrote the same");
        fs::remove_file(&file).unwrap();
        assert_eq!(save("mine", Some("theirs")), Err("deleted-on-disk".to_owned()));
        assert!(!file.exists());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn reads_what_a_project_holds_on_disk() {
        let tmp = env::temp_dir().join(format!("periberri_disk_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        for path in ["periberri.yaml", "content/main/assets/audio/a.wav", "dist/meta.json", ".periberri/assets.gen.ts", "notes.txt", "LICENSE", "hero.png"] {
            commands::atomic_save_file(&tmp.join(path), "x").expect("write file");
        }
        // The first two of the three bytes of a character, as in a file that is still being written.
        fs::write(tmp.join("half.pbtalk"), [0xe3, 0x81]).unwrap();

        let before = commands::read_project_disk(&tmp).expect("read the project");
        assert_eq!(before.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["LICENSE", "notes.txt", "periberri.yaml"]);
        assert_eq!(before.unreadable, ["half.pbtalk"]);
        assert_eq!(before.assets.keys().collect::<Vec<_>>(), ["content/main/assets/audio/a.wav"]);

        commands::atomic_save_file(&tmp.join("content/main/assets/audio/a.wav"), "longer").expect("write file");
        let after = commands::read_project_disk(&tmp).expect("read the project");
        assert_ne!(after.assets, before.assets);
        let _ = fs::remove_dir_all(&tmp);
        assert!(commands::read_project_disk(&tmp).is_err());
    }

    #[test]
    fn encrypted_pak_archive_builds_and_decrypts() {
        let key = [0x42u8; 32];
        let payload = b"PBC_STUDIO_DEMO";
        let pak_bytes = commands::build_pak_archive(
            &[("scenarios/ch01_rain.pbc", AssetKind::Dialogue, payload)],
            Some(key),
        );
        assert!(!pak_bytes.windows(payload.len()).any(|w| w == payload));

        let static_pak: &'static [u8] = Box::leak(pak_bytes.into_boxed_slice());
        let reader = PakReader::from_static_bytes(static_pak, Some(key)).expect("open pak");
        let id = hash_asset_id("scenarios/ch01_rain.pbc");
        assert_eq!(reader.read_asset(id).unwrap(), payload);
    }

    #[test]
    fn project_assets_are_read_from_the_asset_folders_only() {
        let tmp = env::temp_dir().join(format!("periberri_assets_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        for (path, content) in [("content/main/assets/audio/a.wav", "wav"), (".periberri/preview/boot.pak", "pak"), ("dist/other.txt", "x"), ("periberri.yaml", "x")] {
            commands::atomic_save_file(&tmp.join(path), content).expect("write file");
        }
        let read = |name: &str| commands::read_project_asset(&tmp, name);
        assert_eq!(read("content/main/assets/audio/a.wav").as_deref(), Some(&b"wav"[..]));
        assert_eq!(read("boot.pak").as_deref(), Some(&b"pak"[..]));
        assert_eq!(read("other.txt"), None);
        assert_eq!(read("../periberri.yaml"), None);
        assert_eq!(read(&tmp.join("periberri.yaml").to_string_lossy()), None);

        commands::atomic_save_file(&tmp.join("content/main/assets/.DS_Store"), "x").expect("write file");
        commands::atomic_save_file(&tmp.join("content/night/assets/images/room.png"), "png").expect("write file");
        assert_eq!(commands::list_project_assets(&tmp), ["content/main/assets/audio/a.wav", "content/night/assets/images/room.png"]);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn copies_files_and_folders_into_the_project() {
        let tmp = env::temp_dir().join(format!("periberri_copy_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let project = tmp.join("game");
        for path in ["game/periberri.yaml", "game/art/old.png", "desk/a.png", "desk/set/b.wav", "desk/set/in/c.ts", "desk/set/.DS_Store", "other/a.png"] {
            commands::atomic_save_file(&tmp.join(path), path).expect("write file");
        }
        let copy = |sources: &[&str], folder: &str, unsaved: &[&str], replace: bool| {
            let sources: Vec<PathBuf> = sources.iter().map(|path| tmp.join(path)).collect();
            let unsaved: Vec<String> = unsaved.iter().map(|&path| path.to_owned()).collect();
            commands::copy_into_project(&project, &sources, folder, &unsaved, replace)
        };
        let copied = |paths: &[&str]| CopyOutcome { copied: paths.iter().map(|&path| path.to_owned()).collect(), existing: vec![] };
        let existing = |paths: &[&str]| CopyOutcome { copied: vec![], existing: paths.iter().map(|&path| path.to_owned()).collect() };
        let text = |path: &str| fs::read_to_string(tmp.join(path)).unwrap();

        assert_eq!(copy(&["desk/a.png", "desk/set"], "art", &[], false), Ok(copied(&["art/a.png", "art/set/b.wav", "art/set/in/c.ts"])));
        assert_eq!(text("game/art/set/in/c.ts"), "desk/set/in/c.ts");
        assert_eq!(text("desk/a.png"), "desk/a.png");
        assert_eq!(copy(&["desk/a.png"], "", &[], false), Ok(copied(&["a.png"])));

        // One file that is there keeps all of them from being copied.
        commands::atomic_save_file(&tmp.join("desk/new.png"), "new").expect("write file");
        assert_eq!(copy(&["desk/new.png", "other/a.png"], "art", &[], false), Ok(existing(&["art/a.png"])));
        assert!(!project.join("art/new.png").exists());
        assert_eq!(copy(&["desk/new.png"], "art", &["art/new.png"], false), Ok(existing(&["art/new.png"])));
        assert_eq!(copy(&["other/a.png"], "art", &[], true), Ok(copied(&["art/a.png"])));
        assert_eq!(text("game/art/a.png"), "other/a.png");

        assert!(copy(&["desk/a.png", "other/a.png"], "new", &[], true).is_err(), "two files of one name");
        assert!(copy(&["game/art/a.png"], "art", &[], true).is_err(), "a file onto itself");
        assert!(copy(&["game/art"], "art/set", &[], true).is_err(), "a folder into itself");
        assert!(copy(&["desk/a.png"], "../desk", &[], true).is_err());
        assert_eq!(text("game/art/a.png"), "other/a.png");

        assert_eq!(
            commands::list_project_files(&project).unwrap(),
            ["a.png", "art/a.png", "art/old.png", "art/set/b.wav", "art/set/in/c.ts", "periberri.yaml"],
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn app_icons_are_found_anywhere_in_the_project() {
        let tmp = env::temp_dir().join(format!("periberri_icons_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        for path in [
            "icon.png", "art/App.ICNS", "assets/logo.PNG", "art/._App.png", "art/photo.jpg", "periberri.yaml",
            "node_modules/dep/icon.png", "dist/icon.png", ".periberri/icon.png", "art/target/icon.png",
        ] {
            commands::atomic_save_file(&tmp.join(path), path).expect("write file");
        }
        assert_eq!(commands::list_project_icons(&tmp).unwrap(), ["art/App.ICNS", "assets/logo.PNG", "icon.png"]);
        assert!(commands::list_project_icons(&tmp.join("missing")).is_err());

        let read = |name: &str| commands::read_project_icon(&tmp, name);
        assert_eq!(read("art/App.ICNS").as_deref(), Some(&b"art/App.ICNS"[..]));
        assert_eq!(read("periberri.yaml"), None);
        assert_eq!(read("art/../icon.png"), None);
        assert_eq!(read("dist/icon.png"), None);
        assert_eq!(read(&tmp.join("icon.png").to_string_lossy()), None);

        let absolute = tmp.join("icon.png");
        assert_eq!(resolve_app_icon_path(&tmp, " icon.png "), Some(absolute.clone()));
        assert_eq!(resolve_app_icon_path(&tmp, &absolute.to_string_lossy()), Some(absolute));
        assert_eq!(resolve_app_icon_path(&tmp, " "), None);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn perry_doctor_and_workspace_info() {
        let ws = commands::workspace_info();
        assert!(!ws.projects_root.is_empty());

        let report = commands::run_perry_doctor();
        assert_eq!(report.checks.len(), if cfg!(target_os = "linux") { 5 } else { 4 });
        let cargo = report.checks.iter().find(|check| check.id == "cargo").expect("cargo check");
        assert_eq!(cargo.label.contains("run from source"), !cfg!(target_os = "linux"));
        assert!(!report.host_os.is_empty());
    }

    #[test]
    fn native_preview_reports_project_without_entry_script() {
        let tmp = env::temp_dir().join(format!("periberri_preview_noentry_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        commands::atomic_save_file(&tmp.join("periberri.yaml"), "{}").expect("write manifest");

        let result = commands::launch_native_preview(&tmp, "Empty", "dark", |_| {});
        assert!(!result.launched);
        assert_eq!(result.exit_code, Some(1), "{result:?}");
        assert!(result.stderr.contains("entryScript"), "{result:?}");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn project_build_runs_the_pipeline_and_packs_its_output() {
        let tmp = env::temp_dir().join(format!("periberri_project_build_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let manifest = "name: Demo\npipeline:\n  tone:\n    run: tone.mjs\n    outputs: [content/main/assets/audio/tone.wav]\n";
        commands::atomic_save_file(&tmp.join("periberri.yaml"), manifest).expect("write manifest");
        let step = "import fs from 'node:fs';\nimport path from 'node:path';\n\
                    export default ({ outputs }) => {\n\
                      fs.mkdirSync(path.dirname(outputs[0]), { recursive: true });\n\
                      fs.writeFileSync(outputs[0], 'sound');\n};\n";
        commands::atomic_save_file(&tmp.join("tone.mjs"), step).expect("write step");

        let result = commands::build_project_dir(&tmp, None, BuildMode::Release);
        assert!(result.ok, "{result:?}");
        let pak = fs::read(tmp.join("dist/boot.pak")).expect("read pak");
        assert!(pak.windows(5).any(|bytes| bytes == b"sound"));

        commands::atomic_save_file(&tmp.join("tone.mjs"), "export default 1;").expect("break step");
        let result = commands::build_project_dir(&tmp, None, BuildMode::Release);
        assert!(!result.ok);
        assert!(result.output.contains("tone"), "{result:?}");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn project_tests_run_in_a_folder_without_node_modules() {
        let tmp = env::temp_dir().join(format!("periberri_project_tests_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let test_with = |expected: &str| {
            format!(
                "import {{ expect, it }} from 'vitest';\nimport {{ WorldStore }} from '@periberri/core';\n\
                 it('starts empty', () => expect(new WorldStore().entityCount).toBe({expected}));\n"
            )
        };
        commands::atomic_save_file(&tmp.join("src/store.test.ts"), &test_with("0")).expect("write test");
        let result = commands::run_project_tests(&tmp, "");
        assert!(result.ok, "{result:?}");
        assert!(!tmp.join("node_modules").exists());

        commands::atomic_save_file(&tmp.join("src/broken.test.ts"), &test_with("1")).expect("write broken test");
        commands::atomic_save_file(&tmp.join("src2/other.test.ts"), &test_with("0")).expect("write other test");
        let mut result = commands::run_project_tests(&tmp, "src");
        assert!(!result.ok);
        assert!(result.output.contains("starts empty"), "{result:?}");
        result.files.sort_by(|a, b| a.path.cmp(&b.path));
        let file = |path: &str, passed| TestFileResult { path: path.to_owned(), passed };
        assert_eq!(result.files, [file("src/broken.test.ts", false), file("src/store.test.ts", true)]);

        let result = commands::run_project_tests(&tmp, "src/store.test.ts");
        assert!(result.ok, "{result:?}");
        assert_eq!(result.files, [file("src/store.test.ts", true)]);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn compile_refuses_target_without_wgpu_library() {
        let out = commands::run_perry_compile(&env::temp_dir(), "game", "web", BuildMode::Release, false, false, None);
        assert!(!out.ok);
        assert!(out.stderr.contains("not \"web\""), "{out:?}");
    }

    #[cfg(unix)]
    #[test]
    fn compiler_progress_is_told_and_its_output_kept() {
        let script = "echo out; echo 'Warning: 1/2' >&2; \
                      echo '[progress] heartbeat stage=codegen module=/a.ts name=a.ts visited=21/269 collected=269' >&2; \
                      echo '[perry] codegen: modules finished 13/269 (5%; 1.0 min elapsed; ETA ~18.7 min)' >&2; \
                      echo '[perry] codegen: modules finished 26/269 (10%; 1.1 min elapsed; ETA ~9.0 min)' >&2; exit 3";
        let mut told = Vec::new();
        let out = run_compiler(Command::new("sh").args(["-c", script]), |progress| told.push(progress)).expect("run sh");
        assert_eq!(told, [21, 26].map(|reached| CompileProgress { reached, total: 269 }));
        assert_eq!(out.status.code(), Some(3));
        assert_eq!(out.stdout, b"out\n");
        assert!(out.stderr.starts_with(b"Warning: 1/2\n[progress]"), "{out:?}");
    }

    #[cfg(unix)]
    #[test]
    fn preview_process_that_exits_early_is_not_reported_as_launched() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = env::temp_dir().join(format!("periberri_preview_exit_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let bin = tmp.join("game");
        commands::atomic_save_file(&bin, "#!/bin/sh\necho out\necho err >&2\nexit 7\n")
            .expect("write program");
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).expect("chmod");

        let result = start_preview_process(&bin, &tmp, "dark");
        assert!(!result.launched);
        assert_eq!(result.exit_code, Some(7));
        assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("out\n", "err\n"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn ios_orientation_replaces_what_the_plist_allows() {
        let tmp = env::temp_dir().join(format!("periberri_ios_orientation_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let plist = tmp.join("Info.plist");
        let before = r#"{"UISupportedInterfaceOrientations":["all"],"UISupportedInterfaceOrientations~ipad":["all"]}"#;
        for (orientation, expected) in [
            (ScreenOrientation::Any, vec!["all"]),
            (ScreenOrientation::Portrait, vec!["UIInterfaceOrientationPortrait"]),
            (
                ScreenOrientation::Landscape,
                vec!["UIInterfaceOrientationLandscapeLeft", "UIInterfaceOrientationLandscapeRight"],
            ),
        ] {
            commands::atomic_save_file(&plist, before).expect("write plist");
            lock_ios_orientation(&plist, orientation).expect("lock");
            run_macos_tool("/usr/bin/plutil", &["-convert".as_ref(), "json".as_ref(), plist.as_os_str()]).expect("convert");
            let after: serde_json::Value = serde_json::from_slice(&fs::read(&plist).expect("read")).expect("parse");
            assert_eq!(after["UISupportedInterfaceOrientations"], serde_json::json!(expected));
            assert_eq!(after["UISupportedInterfaceOrientations~ipad"], serde_json::json!(expected));
        }
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn icns_container_wraps_png_correctly() {
        let icns = build_icns_from_png(DEFAULT_APP_ICON_PNG);
        assert_eq!(&icns[0..4], b"icns");
        let total = u32::from_be_bytes([icns[4], icns[5], icns[6], icns[7]]) as usize;
        assert_eq!(total, icns.len());
        assert_eq!(&icns[16..24], &DEFAULT_APP_ICON_PNG[0..8]);
    }

    #[test]
    fn real_perry_compile_packages_signed_app_bundle() {
        let report = commands::run_perry_doctor();
        let perry_check = report.checks.iter().find(|c| c.id == "perry").unwrap();
        if perry_check.status != CheckStatus::Ok {
            return;
        }

        let tmp = env::temp_dir().join(format!("periberri_perry_e2e_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        commands::materialize_project(
            &tmp,
            &[
                ProjectTextEntry {
                    path: "periberri.yaml".to_owned(),
                    content: "name: Rainy Afterschool\nentryScript: src/game.ts\n"
                        .to_owned(),
                },
                ProjectTextEntry {
                    path: "src/game.ts".to_owned(),
                    content: "import { defineGame } from '@periberri/core';\n\
                              export default defineGame({ title: 'Rainy Afterschool' });\n"
                        .to_owned(),
                },
            ],
        )
        .expect("materialize");
        fs::create_dir_all(tmp.join("dist")).expect("create dist");
        fs::write(tmp.join("dist/boot.pak"), commands::build_pak_archive(&[], None)).expect("write boot.pak");

        let bundle_opts = BundleOptions {
            app_name: "Rainy Afterschool".to_owned(),
            bundle_id: "com.periberri.rainy-afterschool".to_owned(),
            version: "0.2.0".to_owned(),
            icon_path: None,
            macos_sign_identity: Some("-".to_owned()),
            orientation: ScreenOrientation::Any,
        };

        // External .pak mode, so the archive must be copied into Contents/Resources.
        let out = commands::run_perry_compile(
            &tmp,
            "rainy-afterschool",
            env::consts::OS,
            BuildMode::Release,
            false,
            true,
            Some(&bundle_opts),
        );
        assert!(
            out.ok,
            "perry compile failed:\ncmd: {}\nstdout: {}\nstderr: {}",
            out.command,
            out.stdout,
            out.stderr
        );

        #[cfg(target_os = "macos")]
        {
            let app_bundle = tmp.join("dist/macos/Rainy Afterschool.app");
            assert!(app_bundle.is_dir(), "expected .app at {}", app_bundle.display());
            assert_eq!(
                out.bundle_path.as_deref(),
                Some(app_bundle.to_string_lossy().as_ref())
            );
            assert!(app_bundle.join("Contents/Info.plist").is_file());
            assert!(app_bundle.join("Contents/Resources/AppIcon.icns").is_file());
            assert!(app_bundle.join("Contents/Resources/boot.pak").is_file());
            let bin = app_bundle.join("Contents/MacOS/rainy-afterschool");
            assert!(bin.is_file());

            // Running the game would open a window, so only the signature is checked here.
            let verify = Command::new("/usr/bin/codesign")
                .arg("--verify")
                .arg(&app_bundle)
                .output()
                .expect("codesign verify");
            assert!(verify.status.success(), "codesign verify failed");
        }

        let _ = fs::remove_dir_all(&tmp);
    }
}

//! `periberri-studio build`: builds a game without a window, with the settings in its `periberri.yaml`.

use std::env;
use std::path::{Path, PathBuf};

use crate::{BuildMode, BundleOptions, commands, engine};

const USAGE: &str = "Usage: periberri-studio build <project-dir> [--mode <dev|release>] [--target <macos|windows|linux|ios|ios-simulator>]";

/// What `scripts/readBuildSettings.mjs` prints.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildSettings {
    app_slug: String,
    embed_pak: bool,
    steamworks: bool,
    targets: Vec<String>,
    bundle: BundleOptions,
}

#[derive(Debug, PartialEq, Eq)]
struct BuildArgs {
    project_dir: PathBuf,
    mode: BuildMode,
    target: Option<String>,
}

fn parse_args(args: &[String]) -> Result<BuildArgs, String> {
    let mut project_dir = None;
    let mut mode = BuildMode::Release;
    let mut target = None;
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--mode" => {
                mode = match rest.next().map(String::as_str) {
                    Some("dev") => BuildMode::Dev,
                    Some("release") => BuildMode::Release,
                    _ => return Err("--mode takes dev or release.".to_owned()),
                }
            }
            "--target" => target = Some(rest.next().ok_or("--target takes a platform.")?.clone()),
            flag if flag.starts_with('-') => return Err(format!("Unknown option {flag}.")),
            dir if project_dir.is_none() => project_dir = Some(PathBuf::from(dir)),
            extra => return Err(format!("Unexpected argument {extra}.")),
        }
    }
    let project_dir = project_dir.ok_or("No project directory was given.")?;
    Ok(BuildArgs { project_dir, mode, target })
}

/// The enabled platforms that a Studio on `host_os` builds for, so that one `periberri.yaml` serves a CI job per system.
fn select_targets(enabled: Vec<String>, host_os: &str) -> Result<Vec<String>, String> {
    let selected: Vec<String> = enabled
        .into_iter()
        .filter(|target| target == host_os || (target == "ios" && host_os == "macos"))
        .collect();
    if selected.is_empty() {
        return Err(format!(
            "`targets` in periberri.yaml enables no platform that can be built on {host_os}. Enable one, or pass --target."
        ));
    }
    Ok(selected)
}

fn read_settings(project_dir: &Path) -> Result<BuildSettings, String> {
    let out = engine::node_script("pkgs/app/scripts/readBuildSettings.mjs")?
        .arg(project_dir)
        .output()
        .map_err(|e| format!("Could not start node: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    serde_json::from_slice(&out.stdout).map_err(|e| format!("Could not read the build settings: {e}"))
}

fn build(args: BuildArgs) -> Result<(), String> {
    // `perry compile` runs inside the staged copy, so a relative project path would point elsewhere.
    let project_dir = args
        .project_dir
        .canonicalize()
        .map_err(|e| format!("Cannot open project directory {}: {e}", args.project_dir.display()))?;
    engine::use_engine_beside_executable();
    let settings = read_settings(&project_dir)?;
    let targets = match args.target {
        Some(target) => vec![target],
        None => select_targets(settings.targets, env::consts::OS)?,
    };

    let packed = commands::build_project_dir(&project_dir, None, args.mode);
    if !packed.ok {
        return Err(packed.output);
    }
    println!("{}", packed.output.trim());

    for target in targets {
        let out = commands::run_perry_compile(
            &project_dir,
            &settings.app_slug,
            &target,
            args.mode,
            settings.embed_pak,
            settings.steamworks,
            Some(&settings.bundle),
        );
        println!("$ {}\n{}", out.command, out.stdout.trim());
        if !out.ok {
            return Err(out.stderr);
        }
        eprint!("{}", out.stderr);
        if let Some(path) = out.bundle_path {
            println!("Built for {target}: {path}");
        }
    }
    Ok(())
}

/// Runs the command with the arguments after `build`, and returns the exit code of the program.
pub fn run(args: &[String]) -> u8 {
    let args = match parse_args(args) {
        Ok(args) => args,
        Err(message) => {
            eprintln!("{message}\n{USAGE}");
            return 2;
        }
    };
    match build(args) {
        Ok(()) => 0,
        Err(message) => {
            eprintln!("{}", message.trim());
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ScreenOrientation;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn reads_the_mode_and_target_and_refuses_what_it_does_not_know() {
        let parsed = parse_args(&strings(&["game", "--mode", "dev", "--target", "ios"])).expect("parse");
        let expected = BuildArgs { project_dir: "game".into(), mode: BuildMode::Dev, target: Some("ios".to_owned()) };
        assert_eq!(parsed, expected);
        assert_eq!(parse_args(&strings(&["game"])).expect("parse").mode, BuildMode::Release);
        for refused in [&["game", "--mode", "debug"][..], &["game", "--name", "x"], &["game", "other"], &[]] {
            assert!(parse_args(&strings(refused)).is_err(), "{refused:?}");
        }
    }

    #[test]
    fn reads_the_settings_that_the_script_prints() {
        let printed = r#"{"appSlug":"game","embedPak":true,"steamworks":false,"targets":["ios"],"bundle":{"appName":"Game",
            "bundleId":"com.example.game","version":"1.0.0","iconPath":null,"macosSignIdentity":"-","orientation":"landscape"}}"#;
        let settings: BuildSettings = serde_json::from_str(printed).expect("parse");
        assert_eq!(settings.bundle.orientation, ScreenOrientation::Landscape);
    }

    #[test]
    fn builds_only_the_enabled_targets_of_the_host() {
        let enabled = strings(&["macos", "windows", "ios", "web"]);
        assert_eq!(select_targets(enabled.clone(), "macos").expect("macos"), ["macos", "ios"]);
        assert_eq!(select_targets(enabled.clone(), "windows").expect("windows"), ["windows"]);
        assert!(select_targets(enabled, "linux").is_err());
        assert_eq!(select_targets(strings(&["macos", "linux"]), "linux").expect("linux"), ["linux"]);
    }
}

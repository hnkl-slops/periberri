//! What `perry compile` needs besides Perry to build a game for iOS: Xcode, the libraries of Perry for iOS, and the
//! settings that bring the two together.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::engine;

struct IosTarget {
    sdk: &'static str,
    clang_target: &'static str,
    rust_target: &'static str,
}

fn ios_target(target: &str) -> IosTarget {
    if target == "ios" {
        IosTarget { sdk: "iphoneos", clang_target: "arm64-apple-ios17.0", rust_target: "aarch64-apple-ios" }
    } else {
        IosTarget {
            sdk: "iphonesimulator",
            clang_target: "arm64-apple-ios17.0-simulator",
            rust_target: "aarch64-apple-ios-sim",
        }
    }
}

/// Runs a tool and returns what it printed on stdout.
fn run(cmd: &mut Command) -> Result<String, String> {
    let name = cmd.get_program().to_string_lossy().into_owned();
    let out = cmd.output().map_err(|e| format!("failed to start {name}: {e}"))?;
    if !out.status.success() {
        return Err(format!("{name} failed: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

/// Folder with the libraries that Perry downloaded for `rust_target`. Downloads them first when they are missing.
fn perry_libraries(perry: &Path, rust_target: &str) -> Result<PathBuf, String> {
    let printed = run(Command::new(perry).arg("--version"))?;
    let version = printed.strip_prefix("perry ").ok_or_else(|| format!("unexpected version of Perry: {printed}"))?;
    let home = std::env::home_dir().ok_or("the home folder is unknown")?;
    let libraries = home.join(".perry/targets").join(version).join(rust_target).join("lib");
    if !libraries.is_dir() {
        run(Command::new(perry).args(["target", "add", rust_target]))?;
    }
    Ok(libraries)
}

/// Fills `lib_dir` with the runtime of Perry, and with the stand-in for its standard library that `stdlib.c` explains.
fn prepare_libraries(perry: &Path, target: &IosTarget, lib_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(lib_dir).map_err(|e| format!("failed to create {}: {e}", lib_dir.display()))?;
    let runtime = "libperry_runtime.a.zst";
    fs::copy(perry_libraries(perry, target.rust_target)?.join(runtime), lib_dir.join(runtime))
        .map_err(|e| format!("failed to copy {runtime} of Perry: {e}"))?;
    let object = lib_dir.join("stdlib.o");
    run(Command::new("xcrun")
        .args(["--sdk", target.sdk, "clang", "-target", target.clang_target, "-c"])
        .arg(engine::engine_root()?.join("native/perry-ios-stdlib/stdlib.c"))
        .arg("-o")
        .arg(&object))?;
    run(Command::new("xcrun")
        .args(["libtool", "-static", "-o"])
        .arg(lib_dir.join("libperry_stdlib.a"))
        .arg(&object))?;
    Ok(())
}

/// Sets up `cmd`, a `perry compile` for `target`. `lib_dir` receives the libraries to link.
pub fn configure(cmd: &mut Command, target: &str, lib_dir: &Path) -> Result<(), String> {
    let ios = ios_target(target);
    let sdk_path = run(Command::new("xcrun").args(["--sdk", ios.sdk, "--show-sdk-path"]))
        .map_err(|e| format!("Games for iOS need Xcode. {e}"))?;
    prepare_libraries(&PathBuf::from(cmd.get_program()), &ios, lib_dir)?;
    cmd.env("PERRY_LIB_DIR", lib_dir);
    // UIKit has to start before the program of the game. See `ios_window.rs` of `periberri-wgpu`.
    cmd.env("PERRY_EXTRA_LINK_ARGS", "-Wl,-e,_periberri_ios_main");
    // The build script of `yoga` passes clang the Rust name of the simulator, which clang does not know.
    cmd.env(
        format!("BINDGEN_EXTRA_CLANG_ARGS_{}", ios.rust_target.replace('-', "_")),
        format!("--target={} -isysroot {sdk_path}", ios.clang_target),
    );
    if target == "ios" {
        // The code that Perry generates needs instructions that came with this processor.
        cmd.args(["--march", "apple-a12"]);
    }
    Ok(())
}

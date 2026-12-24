//! Finds the Microsoft libraries an `.exe` is linked with. Their licence does not allow shipping them with the Studio,
//! so everyone who builds for Windows installs them from Microsoft.

use std::env;
use std::path::PathBuf;
use std::process::Command;

use crate::{CheckStatus, HelpLink, ToolCheck, configure_tool_command};

const DOWNLOAD_URL: &str = "https://visualstudio.microsoft.com/visual-cpp-build-tools/";
const LICENSE_URL: &str = "https://visualstudio.microsoft.com/license-terms/";

const MISSING: &str = "Building an .exe needs Visual Studio or its Build Tools, with the workload \
                       \"Desktop development with C++\". They come from Microsoft, under Microsoft's licence.";

pub fn links() -> Vec<HelpLink> {
    vec![
        HelpLink { label: "Download from Microsoft", url: DOWNLOAD_URL },
        HelpLink { label: "Licence terms", url: LICENSE_URL },
    ]
}

/// Folder of the newest Visual Studio with the C++ tools, which include the linker Perry calls.
fn find() -> Option<PathBuf> {
    let vswhere = PathBuf::from(env::var_os("ProgramFiles(x86)")?)
        .join("Microsoft Visual Studio/Installer/vswhere.exe");
    let mut cmd = Command::new(vswhere);
    configure_tool_command(&mut cmd);
    cmd.args(["-latest", "-products", "*", "-property", "installationPath", "-requires"])
        .arg("Microsoft.VisualStudio.Component.VC.Tools.x86.x64");
    let out = cmd.output().ok()?;
    let path = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (!path.is_empty()).then(|| PathBuf::from(path))
}

pub fn check() -> ToolCheck {
    let found = find();
    ToolCheck {
        id: "windows-sdk".to_owned(),
        label: "Windows SDK and C++ libraries".to_owned(),
        status: if found.is_some() { CheckStatus::Ok } else { CheckStatus::Missing },
        version: None,
        links: if found.is_some() { Vec::new() } else { links() },
        detail: found.map_or_else(|| MISSING.to_owned(), |path| path.to_string_lossy().into_owned()),
    }
}

/// Fails with where to get the libraries when `target` needs them and this Windows machine has none.
pub fn require_for(target: &str) -> Result<(), String> {
    if !cfg!(windows) || target != "windows" || find().is_some() {
        return Ok(());
    }
    let links: Vec<String> = links().iter().map(|link| format!("{}: {}", link.label, link.url)).collect();
    Err(format!("{MISSING}\n{}", links.join("\n")))
}

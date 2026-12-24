#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::env;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if let Some((command, rest)) = args.split_first()
        && command == "build"
    {
        return ExitCode::from(periberri_studio_lib::build_command::run(rest));
    }
    periberri_studio_lib::run();
    ExitCode::SUCCESS
}

//! CLI for validating canonical WGSL shaders and generating iPad Metal outputs.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use canvas_shaders::codegen::{GeneratedOutput, generate_all};

const DEFAULT_OUT_DIR: &str = "apps/canvas-ipad/.generated/Shaders";

fn repo_root() -> PathBuf {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest
        .parent()
        .and_then(Path::parent)
        .map_or_else(|| manifest.clone(), Path::to_path_buf)
}

struct CliArgs {
    check_only: bool,
    out_dir: PathBuf,
}

fn parse_args() -> Result<CliArgs, String> {
    let mut check_only = false;
    let mut out_dir: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--check" {
            check_only = true;
        } else if arg == "--out-dir" {
            let value = args
                .next()
                .ok_or_else(|| String::from("--out-dir requires a path argument"))?;
            out_dir = Some(PathBuf::from(value));
        } else if let Some(value) = arg.strip_prefix("--out-dir=") {
            if value.is_empty() {
                return Err(String::from("--out-dir requires a non-empty path"));
            }
            out_dir = Some(PathBuf::from(value));
        } else {
            return Err(format!("unknown argument: {arg}"));
        }
    }
    let resolved = out_dir.unwrap_or_else(|| repo_root().join(DEFAULT_OUT_DIR));
    Ok(CliArgs {
        check_only,
        out_dir: resolved,
    })
}

fn sync_outputs(
    out_dir: &Path,
    outputs: &[GeneratedOutput],
    check_only: bool,
) -> Result<(usize, usize), String> {
    let expected: HashSet<&str> = outputs.iter().map(|item| item.file_name.as_str()).collect();
    let mut updated = 0usize;
    for item in outputs {
        let full = out_dir.join(&item.file_name);
        let existing = fs::read_to_string(&full).ok();
        if existing.as_deref() == Some(item.content.as_str()) {
            continue;
        }
        if check_only {
            return Err(format!(
                "stale generated shader: {} (run `cargo run -p canvas-shaders`)",
                full.display()
            ));
        }
        fs::create_dir_all(out_dir)
            .map_err(|err| format!("failed to create dir {}: {err}", out_dir.display()))?;
        fs::write(&full, &item.content)
            .map_err(|err| format!("failed to write {}: {err}", full.display()))?;
        updated += 1;
    }

    let mut removed = 0usize;
    if out_dir.exists() {
        let entries = fs::read_dir(out_dir)
            .map_err(|err| format!("failed to read dir {}: {err}", out_dir.display()))?;
        for entry_res in entries {
            let entry = entry_res
                .map_err(|err| format!("failed to inspect dir {}: {err}", out_dir.display()))?;
            let path = entry.path();
            let is_metal = path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("metal"));
            if !is_metal {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if expected.contains(name) {
                continue;
            }
            if check_only {
                return Err(format!(
                    "stale generated shader in {}: {name} (run `cargo run -p canvas-shaders`)",
                    out_dir.display()
                ));
            }
            fs::remove_file(&path).map_err(|err| {
                format!("failed to remove stale shader {}: {err}", path.display())
            })?;
            removed += 1;
        }
    }
    Ok((updated, removed))
}

fn main() -> ExitCode {
    let cli = match parse_args() {
        Ok(args) => args,
        Err(err) => {
            eprintln!("[canvas-shaders] {err}");
            return ExitCode::FAILURE;
        }
    };
    let outputs = match generate_all() {
        Ok(list) => list,
        Err(err) => {
            eprintln!("[canvas-shaders] {err}");
            return ExitCode::FAILURE;
        }
    };
    match sync_outputs(&cli.out_dir, &outputs, cli.check_only) {
        Ok((updated, removed)) => {
            if cli.check_only {
                println!(
                    "Canvas shaders up to date ({} files in {}).",
                    outputs.len(),
                    cli.out_dir.display()
                );
            } else {
                println!(
                    "Canvas shaders generated ({} total, {} updated, {} removed) -> {}.",
                    outputs.len(),
                    updated,
                    removed,
                    cli.out_dir.display()
                );
            }
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("[canvas-shaders] {err}");
            ExitCode::FAILURE
        }
    }
}

//! CLI for validating canonical WGSL shaders and generating Web TS + iPad Metal outputs.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use canvas_shaders::codegen::{GeneratedOutput, generate_all};

fn repo_root() -> PathBuf {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest
        .parent()
        .and_then(Path::parent)
        .map_or_else(|| manifest.clone(), Path::to_path_buf)
}

fn sync_outputs(
    root: &Path,
    outputs: &[GeneratedOutput],
    check_only: bool,
) -> Result<usize, String> {
    let mut changed = 0usize;
    for item in outputs {
        let full = root.join(&item.rel_path);
        let existing = fs::read_to_string(&full).ok();
        if existing.as_deref() == Some(item.content.as_str()) {
            continue;
        }
        if check_only {
            return Err(format!(
                "stale generated shader: {} (run `cargo run -p canvas-shaders`)",
                item.rel_path
            ));
        }
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("failed to create dir {}: {err}", parent.display()))?;
        }
        fs::write(&full, &item.content)
            .map_err(|err| format!("failed to write {}: {err}", full.display()))?;
        changed += 1;
    }
    Ok(changed)
}

fn main() -> ExitCode {
    let check_only = std::env::args().any(|a| a == "--check");
    let outputs = match generate_all() {
        Ok(list) => list,
        Err(err) => {
            eprintln!("[canvas-shaders] {err}");
            return ExitCode::FAILURE;
        }
    };
    let root = repo_root();
    match sync_outputs(&root, &outputs, check_only) {
        Ok(changed) => {
            if check_only {
                println!("Canvas shaders up to date ({} files).", outputs.len());
            } else {
                println!(
                    "Canvas shaders generated ({} total, {} updated).",
                    outputs.len(),
                    changed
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

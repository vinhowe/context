//! Validates every canonical WGSL shader and asserts generated Web TS + iPad Metal outputs stay in sync.

use std::fs;
use std::path::{Path, PathBuf};

use canvas_shaders::codegen::generate_all;
use canvas_shaders::specs::SHADER_SPECS;

fn repo_root() -> PathBuf {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest
        .parent()
        .and_then(Path::parent)
        .map_or_else(|| manifest.clone(), Path::to_path_buf)
}

#[test]
fn all_canonical_wgsl_shaders_validate_and_translate_to_msl() {
    let outputs = generate_all();
    assert!(
        outputs.is_ok(),
        "shader generation failed: {:?}",
        outputs.err()
    );
    if let Ok(list) = outputs {
        let metal_count = SHADER_SPECS.iter().filter(|s| s.metal.is_some()).count();
        assert_eq!(list.len(), metal_count + 7);
        for item in &list {
            assert!(
                !item.content.is_empty(),
                "empty output for {}",
                item.rel_path
            );
            if Path::new(&item.rel_path)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("metal"))
            {
                assert!(
                    item.content.contains("#include <metal_stdlib>"),
                    "missing metal_stdlib in {}",
                    item.rel_path
                );
                assert!(
                    !item.content.contains("_buffer_sizes."),
                    "unexpected _buffer_sizes read in {} — verify bounds_check_policies & arrayLength",
                    item.rel_path
                );
                assert!(
                    !item.content.contains("\nfloat linear_channel_to_srgb(")
                        && !item.content.contains("\nuint naga_f2u32("),
                    "helper functions must have `static` linkage in {} for MetalLink",
                    item.rel_path
                );
            }
        }
    }
}

#[test]
fn generated_shader_files_on_disk_are_up_to_date() {
    let root = repo_root();
    let Ok(outputs) = generate_all() else {
        return;
    };
    for item in outputs {
        let full = root.join(&item.rel_path);
        let existing = fs::read_to_string(&full);
        assert_eq!(
            existing.ok().as_deref(),
            Some(item.content.as_str()),
            "generated shader {} is out of date — run `cargo run -p canvas-shaders`",
            item.rel_path
        );
    }
}

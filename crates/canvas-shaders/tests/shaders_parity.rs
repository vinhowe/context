//! Validates every canonical WGSL shader and asserts generated iPad Metal outputs maintain parity.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use canvas_shaders::codegen::generate_all;
use canvas_shaders::specs::SHADER_SPECS;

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
        assert_eq!(list.len(), metal_count);
        let mut seen = HashSet::new();
        for item in &list {
            assert!(
                seen.insert(item.file_name.as_str()),
                "duplicate generated shader file name: {}",
                item.file_name
            );
            assert!(
                !item.content.is_empty(),
                "empty output for {}",
                item.file_name
            );
            assert!(
                Path::new(&item.file_name)
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("metal")),
                "expected .metal output file name, got {}",
                item.file_name
            );
            assert!(
                item.content.contains("#include <metal_stdlib>"),
                "missing metal_stdlib in {}",
                item.file_name
            );
            assert!(
                !item.content.contains("_buffer_sizes."),
                "unexpected _buffer_sizes read in {} — verify bounds_check_policies & arrayLength",
                item.file_name
            );
            assert!(
                !item.content.contains("\nfloat linear_channel_to_srgb(")
                    && !item.content.contains("\nuint naga_f2u32("),
                "helper functions must have `static` linkage in {} for MetalLink",
                item.file_name
            );
        }
    }
}

#[test]
fn generated_msl_preserves_squircle_hdr_ink_and_slug_parity() {
    let Ok(outputs) = generate_all() else {
        return;
    };
    let by_name: HashMap<&str, &str> = outputs
        .iter()
        .map(|item| (item.file_name.as_str(), item.content.as_str()))
        .collect();

    for name in ["GeneratedRectShader.metal", "GeneratedImageShader.metal"] {
        let src = by_name.get(name).copied().unwrap_or("");
        assert!(
            src.contains("3.2490096"),
            "{name} must match WGSL squircle exponent 3.2490096"
        );
    }

    for name in [
        "GeneratedGridShader.metal",
        "GeneratedRectShader.metal",
        "GeneratedInkShader.metal",
        "GeneratedImageShader.metal",
        "GeneratedSlugShader.metal",
    ] {
        let src = by_name.get(name).copied().unwrap_or("");
        assert!(
            src.contains("float is_linear;"),
            "{name} must declare float is_linear"
        );
    }

    let ink = by_name
        .get("GeneratedInkShader.metal")
        .copied()
        .unwrap_or("");
    assert!(ink.contains("sd_quad_bezier("));
    assert!(ink.contains("ink_join_clipped("));

    let slug = by_name
        .get("GeneratedSlugShader.metal")
        .copied()
        .unwrap_or("");
    assert!(slug.contains("mix(cov_dark, cov_light, percep_l)"));
}

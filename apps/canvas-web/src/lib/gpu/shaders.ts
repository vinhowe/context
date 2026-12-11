// Loads canonical WGSL sources from `crates/canvas-shaders/wgsl/` at build/test time via `?raw`
// and expands `// @include <chunk>[#<section>]` directives (mirroring `crates/canvas-shaders/src/codegen.rs`).
import cameraChunk from "../../../../../crates/canvas-shaders/wgsl/chunks/camera.wgsl?raw";
import colorMathChunk from "../../../../../crates/canvas-shaders/wgsl/chunks/color_math.wgsl?raw";
import inkBezierChunk from "../../../../../crates/canvas-shaders/wgsl/chunks/ink_bezier.wgsl?raw";
import inkCommonChunk from "../../../../../crates/canvas-shaders/wgsl/chunks/ink_common.wgsl?raw";
import squircleChunk from "../../../../../crates/canvas-shaders/wgsl/chunks/squircle.wgsl?raw";
import compositeRaw from "../../../../../crates/canvas-shaders/wgsl/composite.wgsl?raw";
import gridRaw from "../../../../../crates/canvas-shaders/wgsl/grid.wgsl?raw";
import imageRaw from "../../../../../crates/canvas-shaders/wgsl/image.wgsl?raw";
import inkRaw from "../../../../../crates/canvas-shaders/wgsl/ink.wgsl?raw";
import inkAtlasRaw from "../../../../../crates/canvas-shaders/wgsl/ink_atlas.wgsl?raw";
import rectRaw from "../../../../../crates/canvas-shaders/wgsl/rect.wgsl?raw";
import reticleRaw from "../../../../../crates/canvas-shaders/wgsl/reticle.wgsl?raw";
import slugRaw from "../../../../../crates/canvas-shaders/wgsl/slug.wgsl?raw";
import tileCompositeRaw from "../../../../../crates/canvas-shaders/wgsl/tile_composite.wgsl?raw";
import toolbar3dBakeRaw from "../../../../../crates/canvas-shaders/wgsl/toolbar_3d_bake.wgsl?raw";
import toolbar3dMeshRaw from "../../../../../crates/canvas-shaders/wgsl/toolbar_3d_mesh.wgsl?raw";

const CHUNKS: Readonly<Record<string, string>> = {
  camera: cameraChunk,
  color_math: colorMathChunk,
  ink_bezier: inkBezierChunk,
  ink_common: inkCommonChunk,
  squircle: squircleChunk,
};

function resolveChunk(spec: string): string {
  const hash = spec.indexOf("#");
  const chunkName = hash >= 0 ? spec.slice(0, hash) : spec;
  const section = hash >= 0 ? spec.slice(hash + 1) : null;
  const raw = CHUNKS[chunkName];
  if (raw === undefined) throw new Error(`Unknown WGSL include chunk: ${chunkName}`);
  if (!section) return raw;
  let active = false;
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("// @section ")) active = trimmed.slice("// @section ".length).trim() === section;
    else if (active) out.push(line);
  }
  if (out.length === 0) throw new Error(`Unknown WGSL include section: ${spec}`);
  return `${out.join("\n")}\n`;
}

function expandWgsl(source: string): string {
  const out: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("// @include ")) {
      out.push(expandWgsl(resolveChunk(trimmed.slice("// @include ".length).trim())).trimEnd());
    } else {
      out.push(line);
    }
  }
  return `${out.join("\n").trimEnd()}\n`;
}

export const COLOR_MATH_WGSL = expandWgsl(colorMathChunk);
export const SD_ROUND_BOX_WGSL = expandWgsl(squircleChunk);

export const GRID_WGSL = expandWgsl(gridRaw);
export const RECT_WGSL = expandWgsl(rectRaw);
export const INK_WGSL = expandWgsl(inkRaw);
export const INK_ATLAS_WGSL = expandWgsl(inkAtlasRaw);
export const RETICLE_WGSL = expandWgsl(reticleRaw);
export const COMPOSITE_WGSL = expandWgsl(compositeRaw);
export const TILE_COMPOSITE_WGSL = expandWgsl(tileCompositeRaw);
export const SLUG_WGSL = expandWgsl(slugRaw);
export const IMAGE_WGSL = expandWgsl(imageRaw);
export const WGSL_TOOLBAR_BAKE = expandWgsl(toolbar3dBakeRaw);
export const WGSL_TOOLBAR_MESH = expandWgsl(toolbar3dMeshRaw);

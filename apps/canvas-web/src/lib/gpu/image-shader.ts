// Thin re-export shim for canonical Naga-validated Image WGSL shader + quad state flags.
export { IMAGE_WGSL } from "./generated-image-shader.ts";

export const IMAGE_FLOATS_PER_QUAD = 16;
export const IMAGE_STATE_TEXTURE = 0;
export const IMAGE_STATE_LOADING = 1;
export const IMAGE_STATE_MISSING = 2;
export const IMAGE_STATE_CORRUPT = 3;
export const IMAGE_FLAG_LOCKED = 4;
export const IMAGE_FLAG_BORDER = 8;

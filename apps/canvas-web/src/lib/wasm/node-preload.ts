import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type CanvasClientDelegates, registerCanvasClientDelegates } from "./client-delegates.ts";

registerHooks({
  load(url, context, nextLoad) {
    const parsed = new URL(url);
    if (parsed.protocol === "file:" && parsed.pathname.endsWith(".wgsl")) {
      const source = readFileSync(fileURLToPath(parsed), "utf8");
      return { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(source)};` };
    }
    return nextLoad(url, context);
  },
});

interface WasmPkgModule extends CanvasClientDelegates {
  initSync: (opts: { module: Uint8Array }) => unknown;
}

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");
const WASM_JS = resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm.js");
const WASM_BIN = resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm_bg.wasm");

if (!existsSync(WASM_JS) || !existsSync(WASM_BIN)) {
  throw new Error(
    `Missing prebuilt canvas-wasm pkg at ${WASM_JS}. Run \`just build-wasm\` before running @context/canvas-web tests.`,
  );
}

const mod = (await import(pathToFileURL(WASM_JS).href)) as WasmPkgModule;
mod.initSync({ module: readFileSync(WASM_BIN) });
registerCanvasClientDelegates({
  staticCallJson: mod.staticCallJson,
  rgbaToLumaGrid32: mod.rgbaToLumaGrid32,
  sampleLumaGrid32: mod.sampleLumaGrid32,
  buildToolbarMeshPack: mod.buildToolbarMeshPack,
  buildContextLogoMeshPack: mod.buildContextLogoMeshPack,
  detectMediaMime: mod.detectMediaMime,
});

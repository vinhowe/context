import { buildContextLogoAsset } from "#lib/gpu/context-logo-3d-asset";
import type { ToolbarIconsAsset } from "#lib/gpu/toolbar-3d-curves";
import { encodeToolbarFrame, ensureMsaaTargets, type MsaaTargets } from "#lib/gpu/toolbar-3d-pass";
import { createToolbarGpuState } from "#lib/gpu/toolbar-3d-setup";
import {
  BASE_LX,
  BASE_LY,
  BASE_LZ,
  detectLightTheme,
  FIX_SH_LX,
  FIX_SH_LY,
  LIGHT_FOLLOW,
  SHADOW_SOFTNESS,
  type SpringAxis,
  type SpringParams,
  stepAxis,
  type ToolbarGpuState,
} from "#lib/gpu/toolbar-3d-types";

export interface Logo3DInitOptions {
  readonly canvas: HTMLCanvasElement;
  readonly forceTheme?: "dark" | "light";
  readonly shadowOpacity?: number;
}

const LIGHT_SPRING: SpringParams = { k: 180, d: 24, epsV: 1e-3, epsVel: 2e-3 };
const AWAKE_SPRING: SpringParams = { k: 220, d: 28, epsV: 1e-3, epsVel: 2e-3 };
const REST_AWAKE = 0.22;
const HOVER_AWAKE = 0.96;
const PROXIMITY_RADIUS = 180;

function clampUnit(x: number): number {
  return Math.max(-1, Math.min(1, x));
}

/**
 * 3D WebGPU renderer for the unboxed Context 5-loop logo.
 * Reuses the exact 3D tube mesh + GPU crossing-shadow bake + 4x MSAA Porcelain/Obsidian
 * shader from the 3D toolbar, but keeps rotX = rotY = persp = 0 (zero parallax / zero tilt)
 * and glides only the studio key-light + matte-to-glossy sheen on pointer approach.
 */
export class Logo3DRenderer {
  private readonly asset: ToolbarIconsAsset;
  private readonly gpu: ToolbarGpuState;
  private readonly canvas: HTMLCanvasElement;
  private readonly forceTheme: "dark" | "light" | undefined;
  private readonly shadowOpacity: number;
  private readonly instData = new Float32Array(24);
  private readonly globalsData = new Float32Array(8);
  private readonly lx: SpringAxis = { v: BASE_LX, vel: 0 };
  private readonly ly: SpringAxis = { v: BASE_LY, vel: 0 };
  private readonly awake: SpringAxis = { v: REST_AWAKE, vel: 0 };

  private msaa: MsaaTargets | null = null;
  private resizeObserver: ResizeObserver;
  private themeObserver: MutationObserver;
  private mediaDark: MediaQueryList | null;
  private isLightTheme = false;
  private mouseX = -9999;
  private mouseY = -9999;
  private mouseInside = false;
  private rafId: number | null = null;
  private lastTs = 0;
  private disposed = false;

  private constructor(asset: ToolbarIconsAsset, gpu: ToolbarGpuState, opts: Logo3DInitOptions) {
    this.asset = asset;
    this.gpu = gpu;
    this.canvas = opts.canvas;
    this.forceTheme = opts.forceTheme;
    this.shadowOpacity = opts.shadowOpacity ?? 0.55;
    this.isLightTheme = this.resolveLightTheme();

    this.resizeObserver = new ResizeObserver(() => this.syncSize());
    this.resizeObserver.observe(this.canvas);
    this.themeObserver = new MutationObserver(() => this.syncTheme());
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    this.mediaDark =
      typeof globalThis.matchMedia === "function" ? globalThis.matchMedia("(prefers-color-scheme: dark)") : null;
    this.mediaDark?.addEventListener("change", this.handleThemeChange);

    window.addEventListener("pointermove", this.handlePointerMove, { passive: true });
    window.addEventListener("pointerleave", this.handlePointerLeave, { passive: true });

    this.syncSize();
    this.wake();
  }

  static async create(opts: Logo3DInitOptions): Promise<Logo3DRenderer | null> {
    const asset = buildContextLogoAsset();
    const gpu = await createToolbarGpuState(opts.canvas, asset);
    return gpu ? new Logo3DRenderer(asset, gpu, opts) : null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.themeObserver.disconnect();
    this.mediaDark?.removeEventListener("change", this.handleThemeChange);
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerleave", this.handlePointerLeave);
    this.msaa?.color.destroy();
    this.msaa?.depth.destroy();
    this.gpu.meshVertBuf.destroy();
    this.gpu.meshIdxBuf.destroy();
    this.gpu.instBuf.destroy();
    this.gpu.globalsBuf.destroy();
    this.gpu.shadowAtlas.destroy();
    this.gpu.device.destroy();
  }

  private resolveLightTheme(): boolean {
    if (this.forceTheme === "light") return true;
    if (this.forceTheme === "dark") return false;
    return detectLightTheme();
  }

  private syncTheme(): void {
    const next = this.resolveLightTheme();
    if (next !== this.isLightTheme) {
      this.isLightTheme = next;
      this.wake();
    }
  }

  private syncSize(): void {
    if (this.disposed) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(2, Math.round(rect.width * dpr));
    const ph = Math.max(2, Math.round(rect.height * dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.wake();
  }

  private wake(): void {
    if (this.disposed || this.rafId !== null) return;
    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  private readonly handleThemeChange = (): void => {
    this.syncTheme();
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    this.mouseX = e.clientX;
    this.mouseY = e.clientY;
    this.mouseInside = true;
    this.wake();
  };

  private readonly handlePointerLeave = (): void => {
    this.mouseInside = false;
    this.wake();
  };

  private computeTargets(): { lx: number; ly: number; awake: number } {
    if (!this.mouseInside) return { lx: BASE_LX, ly: BASE_LY, awake: REST_AWAKE };
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return { lx: BASE_LX, ly: BASE_LY, awake: REST_AWAKE };
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const dx = (this.mouseX - cx) / PROXIMITY_RADIUS;
    const dy = (this.mouseY - cy) / PROXIMITY_RADIUS;
    const dist = Math.hypot(dx, dy);
    if (dist >= 1.6) return { lx: BASE_LX, ly: BASE_LY, awake: REST_AWAKE };
    const near = Math.max(0, 1 - dist / 1.6);
    const lx = BASE_LX + clampUnit(dx) * LIGHT_FOLLOW * 0.65 * near;
    const ly = BASE_LY + clampUnit(dy) * LIGHT_FOLLOW * 0.65 * near;
    const awake = REST_AWAKE + (HOVER_AWAKE - REST_AWAKE) * Math.pow(near, 1.25);
    return { lx, ly, awake };
  }

  private packAndSubmit(): void {
    const icon = this.asset.icons[0];
    if (!icon || this.canvas.width < 2 || this.canvas.height < 2) return;

    const lLen = Math.hypot(this.lx.v, this.ly.v, BASE_LZ);
    const shLen = Math.hypot(FIX_SH_LX, FIX_SH_LY, BASE_LZ);
    const pxWorld = 128.0 / Math.max(1, this.canvas.width);

    // Zero parallax / zero 3D tilt: rotX = rotY = lift = press = persp = 0
    this.instData.set([
      0,
      0,
      1,
      1,
      0,
      0,
      0,
      0,
      icon.chunkStart,
      icon.chunkCount,
      icon.rEst,
      pxWorld,
      this.lx.v / lLen,
      this.ly.v / lLen,
      BASE_LZ / lLen,
      0.0,
      FIX_SH_LX / shLen,
      FIX_SH_LY / shLen,
      BASE_LZ / shLen,
      0,
      0,
      Math.max(0, Math.min(1, this.awake.v)),
      0,
      0,
    ]);

    this.globalsData.set([this.isLightTheme ? 1 : 0, 0, 0, 0, this.shadowOpacity, SHADOW_SOFTNESS, 0, 0]);
    this.gpu.device.queue.writeBuffer(this.gpu.globalsBuf, 0, this.globalsData);
    this.gpu.device.queue.writeBuffer(this.gpu.instBuf, 0, this.instData);
    this.msaa = ensureMsaaTargets(this.gpu, this.msaa, this.canvas.width, this.canvas.height);
    encodeToolbarFrame(this.gpu, this.msaa, 1);
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (this.disposed) return;
    const dt = Math.min(0.032, Math.max(0.001, (now - this.lastTs) / 1000));
    this.lastTs = now;

    const target = this.computeTargets();
    const moveLx = stepAxis(this.lx, target.lx, LIGHT_SPRING, dt);
    const moveLy = stepAxis(this.ly, target.ly, LIGHT_SPRING, dt);
    const moveAwake = stepAxis(this.awake, target.awake, AWAKE_SPRING, dt);
    const moving = moveLx || moveLy || moveAwake;

    this.packAndSubmit();
    if (moving) this.rafId = requestAnimationFrame(this.tick);
  };
}

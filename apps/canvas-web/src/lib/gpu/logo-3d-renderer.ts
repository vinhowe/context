import { resolveAdaptiveObsidian } from "#lib/gpu/backdrop-luminance";
import { buildContextLogoMeshPack, type ToolbarMeshPack } from "#lib/gpu/toolbar-3d-mesh";
import { encodeToolbarFrame, ensureMsaaTargets, type MsaaTargets } from "#lib/gpu/toolbar-3d-pass";
import { createToolbarGpuState, disposeToolbarGpuState, watchToolbarGpuRecovery } from "#lib/gpu/toolbar-3d-setup";
import { ensureCanvasWasm } from "#lib/wasm/init";
import {
  BASE_LX,
  BASE_LY,
  BASE_LZ,
  detectLightTheme,
  FIX_SH_LX,
  FIX_SH_LY,
  LIGHT_FOLLOW,
  PERSP_FACTOR,
  SHADOW_SOFTNESS,
  SHADOW_SPRING_D,
  SHADOW_SPRING_K,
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

const ROT_SPRING: SpringParams = { k: 220, d: 20, epsV: 2e-4, epsVel: 1e-3 };
const LIFT_SPRING: SpringParams = { k: 240, d: 21, epsV: 5e-4, epsVel: 2e-3 };
const LIGHT_SPRING: SpringParams = { k: 180, d: 22, epsV: 1e-3, epsVel: 2e-3 };
const SH_SPRING: SpringParams = { k: SHADOW_SPRING_K, d: SHADOW_SPRING_D, epsV: 5e-4, epsVel: 2e-3 };
const AWAKE_SPRING: SpringParams = { k: 220, d: 26, epsV: 1e-3, epsVel: 2e-3 };
const INV_SPRING: SpringParams = { k: 180, d: 26, epsV: 1e-3, epsVel: 2e-3 };

const MAX_LOGO_TILT_RAD = (18 * Math.PI) / 180;
const REST_AWAKE = 0.46;
const HOVER_AWAKE = 1.0;
const PROXIMITY_RADIUS = 220;

interface LogoTargets {
  readonly rx: number;
  readonly ry: number;
  readonly lift: number;
  readonly lx: number;
  readonly ly: number;
  readonly shLx: number;
  readonly shLy: number;
  readonly awake: number;
}

const REST_TARGETS: LogoTargets = {
  rx: 0,
  ry: 0,
  lift: 0,
  lx: BASE_LX,
  ly: BASE_LY,
  shLx: FIX_SH_LX,
  shLy: FIX_SH_LY,
  awake: REST_AWAKE,
};

function clampUnit(x: number): number {
  return Math.max(-1, Math.min(1, x));
}

/**
 * 3D WebGPU renderer for the unboxed Context 5-loop logo.
 * Reuses the exact 3D tube mesh + GPU crossing-shadow bake + 4x MSAA Porcelain/Obsidian
 * PBR shader from the 3D toolbar, with tasteful 3D parallax tilt and vivid cursor-driven
 * studio relighting (especially expressive on Light Mode Obsidian) that settles to 0 FPS at idle.
 */
export class Logo3DRenderer {
  private readonly asset: ToolbarMeshPack;
  private gpu: ToolbarGpuState | null;
  private readonly recovery: { dispose: () => void };
  private readonly canvas: HTMLCanvasElement;
  private readonly forceTheme: "dark" | "light" | undefined;
  private readonly shadowOpacity: number;
  private readonly instData = new Float32Array(24);
  private readonly globalsData = new Float32Array(8);
  private readonly rx: SpringAxis = { v: 0, vel: 0 };
  private readonly ry: SpringAxis = { v: 0, vel: 0 };
  private readonly lift: SpringAxis = { v: 0, vel: 0 };
  private readonly lx: SpringAxis = { v: BASE_LX, vel: 0 };
  private readonly ly: SpringAxis = { v: BASE_LY, vel: 0 };
  private readonly shLx: SpringAxis = { v: FIX_SH_LX, vel: 0 };
  private readonly shLy: SpringAxis = { v: FIX_SH_LY, vel: 0 };
  private readonly awake: SpringAxis = { v: REST_AWAKE, vel: 0 };
  private readonly invMix: SpringAxis = { v: 0, vel: 0 };

  private msaa: MsaaTargets | null = null;
  private resizeObserver: ResizeObserver;
  private themeObserver: MutationObserver;
  private mediaDark: MediaQueryList | null;
  private isLightTheme = false;
  private backdropLuminance: number | null = null;
  private adaptiveObsidian = false;
  private mouseX = -9999;
  private mouseY = -9999;
  private mouseInside = false;
  private rafId: number | null = null;
  private lastTs = 0;
  private disposed = false;

  private constructor(asset: ToolbarMeshPack, gpu: ToolbarGpuState, opts: Logo3DInitOptions) {
    this.asset = asset;
    this.gpu = gpu;
    this.canvas = opts.canvas;
    this.forceTheme = opts.forceTheme;
    this.shadowOpacity = opts.shadowOpacity ?? 0.65;
    this.isLightTheme = this.resolveLightTheme();
    this.adaptiveObsidian = this.isLightTheme;
    this.recovery = watchToolbarGpuRecovery({
      canvas: opts.canvas,
      pack: asset,
      initialGpu: gpu,
      onLost: () => this.releaseGpuResources(),
      onRecovered: (next) => {
        this.gpu = next;
        this.wake();
      },
    });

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
    await ensureCanvasWasm();
    const pack = buildContextLogoMeshPack();
    const gpu = await createToolbarGpuState(opts.canvas, pack);
    return gpu ? new Logo3DRenderer(pack, gpu, opts) : null;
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
    this.recovery.dispose();
    this.releaseGpuResources();
  }

  private releaseGpuResources(): void {
    this.msaa?.color.destroy();
    this.msaa?.depth.destroy();
    this.msaa = null;
    if (this.gpu) {
      disposeToolbarGpuState(this.gpu);
      this.gpu = null;
    }
  }

  /** Adapt Porcelain <-> Obsidian material smoothly to the actual rendered lightness behind the logo. */
  setBackdropLuminance(lum: number | null): void {
    if (this.disposed || this.forceTheme) return;
    const isInitial = this.backdropLuminance === null;
    this.backdropLuminance = lum;
    const nextObs = resolveAdaptiveObsidian(lum, this.adaptiveObsidian, this.isLightTheme);
    const targetInv = nextObs !== this.isLightTheme ? 1 : 0;
    if (nextObs === this.adaptiveObsidian && !isInitial) return;
    this.adaptiveObsidian = nextObs;
    if (isInitial) {
      this.invMix.v = targetInv;
      this.invMix.vel = 0;
    }
    this.wake();
  }

  private resolveLightTheme(): boolean {
    if (this.forceTheme === "light") return true;
    if (this.forceTheme === "dark") return false;
    return detectLightTheme();
  }

  private syncTheme(): void {
    const next = this.resolveLightTheme();
    if (next !== this.isLightTheme) {
      const prevObs = this.adaptiveObsidian;
      this.isLightTheme = next;
      if (this.backdropLuminance === null) {
        this.adaptiveObsidian = next;
        this.invMix.v = 0;
        this.invMix.vel = 0;
      } else {
        // Preserve visual Obsidian/Porcelain continuity when OS theme flips while over content.
        this.invMix.v = prevObs !== next ? 1 : 0;
        this.invMix.vel = 0;
      }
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

  private computeTargets(): LogoTargets {
    if (!this.mouseInside) return REST_TARGETS;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return REST_TARGETS;

    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const rawDx = this.mouseX - cx;
    const rawDy = this.mouseY - cy;
    const dist = Math.hypot(rawDx, rawDy);
    if (dist >= PROXIMITY_RADIUS * 1.5) return REST_TARGETS;

    const near = Math.max(0, 1 - dist / (PROXIMITY_RADIUS * 1.5));
    const hoverSpan = Math.max(28, rect.width * 0.85);
    const ndx = clampUnit(rawDx / hoverSpan);
    const ndy = clampUnit(rawDy / hoverSpan);
    const ldx = clampUnit(rawDx / (PROXIMITY_RADIUS * 0.75));
    const ldy = clampUnit(rawDy / (PROXIMITY_RADIUS * 0.75));

    const tiltWeight = Math.pow(near, 1.35);
    const awakeWeight = Math.min(1, Math.pow(near, 0.75) * 1.15);
    return {
      rx: -ndy * MAX_LOGO_TILT_RAD * tiltWeight,
      ry: ndx * MAX_LOGO_TILT_RAD * tiltWeight,
      lift: 0.38 * Math.pow(near, 1.6),
      lx: BASE_LX * (1 - 0.55 * near) + ldx * LIGHT_FOLLOW * 1.25 * near,
      ly: BASE_LY * (1 - 0.55 * near) + ldy * LIGHT_FOLLOW * 1.25 * near,
      shLx: FIX_SH_LX * (1 - 0.55 * near) + ldx * LIGHT_FOLLOW * 0.75 * near,
      shLy: FIX_SH_LY * (1 - 0.55 * near) + ldy * LIGHT_FOLLOW * 0.75 * near,
      awake: REST_AWAKE + (HOVER_AWAKE - REST_AWAKE) * awakeWeight,
    };
  }

  private packAndSubmit(): void {
    const gpu = this.gpu;
    const icon = this.asset.icons[0];
    if (!gpu || !icon || this.canvas.width < 2 || this.canvas.height < 2) return;

    const lLen = Math.hypot(this.lx.v, this.ly.v, BASE_LZ);
    const shLen = Math.hypot(this.shLx.v, this.shLy.v, BASE_LZ);
    const pxWorld = 128.0 / Math.max(1, this.canvas.width);

    this.instData.set([
      0,
      0,
      1,
      1,
      this.rx.v,
      this.ry.v,
      this.lift.v,
      0,
      icon.chunkStart,
      icon.chunkCount,
      icon.rEst,
      pxWorld,
      this.lx.v / lLen,
      this.ly.v / lLen,
      BASE_LZ / lLen,
      PERSP_FACTOR,
      this.shLx.v / shLen,
      this.shLy.v / shLen,
      BASE_LZ / shLen,
      0,
      Math.max(0, Math.min(1, this.invMix.v)),
      Math.max(0, Math.min(1, this.awake.v)),
      0,
      0,
    ]);

    this.globalsData.set([this.isLightTheme ? 1 : 0, 0, 0, 0, this.shadowOpacity, SHADOW_SOFTNESS, 0, 0]);
    gpu.device.queue.writeBuffer(gpu.globalsBuf, 0, this.globalsData);
    gpu.device.queue.writeBuffer(gpu.instBuf, 0, this.instData);
    this.msaa = ensureMsaaTargets(gpu, this.msaa, this.canvas.width, this.canvas.height);
    encodeToolbarFrame(gpu, this.msaa, 1);
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (this.disposed) return;
    const dt = Math.min(0.032, Math.max(0.001, (now - this.lastTs) / 1000));
    this.lastTs = now;

    const targetInv = this.adaptiveObsidian !== this.isLightTheme ? 1 : 0;
    const target = this.computeTargets();
    const active = [
      stepAxis(this.rx, target.rx, ROT_SPRING, dt),
      stepAxis(this.ry, target.ry, ROT_SPRING, dt),
      stepAxis(this.lift, target.lift, LIFT_SPRING, dt),
      stepAxis(this.lx, target.lx, LIGHT_SPRING, dt),
      stepAxis(this.ly, target.ly, LIGHT_SPRING, dt),
      stepAxis(this.shLx, target.shLx, SH_SPRING, dt),
      stepAxis(this.shLy, target.shLy, SH_SPRING, dt),
      stepAxis(this.awake, target.awake, AWAKE_SPRING, dt),
      stepAxis(this.invMix, targetInv, INV_SPRING, dt),
    ];

    this.packAndSubmit();
    if (active.some(Boolean)) this.rafId = requestAnimationFrame(this.tick);
  };
}

import { logo3dStepAndPack } from "$canvas-wasm";
import { resolveAdaptiveObsidian } from "#lib/gpu/backdrop-luminance";
import { buildContextLogoMeshPack, type ToolbarMeshPack } from "#lib/gpu/toolbar-3d-mesh";
import { Chrome3DSurfaceHost } from "#lib/gpu/toolbar-3d-pass";
import { createToolbarGpuState } from "#lib/gpu/toolbar-3d-setup";
import { detectLightTheme, SHADOW_SOFTNESS, type ToolbarGpuState } from "#lib/gpu/toolbar-3d-types";
import { syncCanvasPixelSize } from "#lib/gpu/webgpu-pipelines";
import { ensureCanvasWasm } from "#lib/wasm/init";

export interface Logo3DInitOptions {
  readonly canvas: HTMLCanvasElement;
  readonly forceTheme?: "dark" | "light";
  readonly shadowOpacity?: number;
}

const PROXIMITY_RADIUS = 220;

/**
 * 3D WebGPU renderer for the unboxed Context 5-loop logo.
 * Delegates spring physics, cursor relighting, and 24-float GPU instance packing to
 * Rust `canvas-client::logo_3d` and reuses the 3D toolbar WebGPU pipelines.
 */
export class Logo3DRenderer {
  private readonly asset: ToolbarMeshPack;
  private readonly host: Chrome3DSurfaceHost;
  private readonly canvas: HTMLCanvasElement;
  private readonly forceTheme: "dark" | "light" | undefined;
  private readonly shadowOpacity: number;
  private readonly spring = new Float32Array(18);
  private readonly input = new Float32Array(12);
  private readonly instData = new Float32Array(24);
  private readonly globalsData = new Float32Array(8);

  private isLightTheme = false;
  private backdropLuminance: number | null = null;
  private adaptiveObsidian = false;
  private initialized = false;
  private mouseX = -9999;
  private mouseY = -9999;
  private mouseInside = false;
  private wasNearPointer = false;
  private cachedRect: DOMRect | null = null;

  private constructor(asset: ToolbarMeshPack, gpu: ToolbarGpuState, opts: Logo3DInitOptions) {
    this.asset = asset;
    this.canvas = opts.canvas;
    this.forceTheme = opts.forceTheme;
    this.shadowOpacity = opts.shadowOpacity ?? 0.65;
    this.isLightTheme = this.resolveLightTheme();
    this.adaptiveObsidian = this.isLightTheme;

    this.host = new Chrome3DSurfaceHost({
      canvas: opts.canvas,
      resizeTarget: opts.canvas,
      pack: asset,
      initialGpu: gpu,
      maxDtSec: 0.032,
      onResize: () => this.syncSize(),
      onThemeChange: () => this.syncTheme(),
      onFrame: (activeGpu, dt) => this.renderFrame(activeGpu, dt),
    });

    window.addEventListener("pointermove", this.handlePointerMove, { passive: true });
    window.addEventListener("pointerleave", this.handlePointerLeave, { passive: true });
    window.addEventListener("resize", this.handleViewportChange, { passive: true });
    window.addEventListener("scroll", this.handleViewportChange, { passive: true, capture: true });

    this.syncSize();
    this.host.wake();
  }

  static async create(opts: Logo3DInitOptions): Promise<Logo3DRenderer | null> {
    await ensureCanvasWasm();
    const pack = buildContextLogoMeshPack();
    const gpu = await createToolbarGpuState(opts.canvas, pack);
    return gpu ? new Logo3DRenderer(pack, gpu, opts) : null;
  }

  dispose(): void {
    if (this.host.disposed) return;
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerleave", this.handlePointerLeave);
    window.removeEventListener("resize", this.handleViewportChange);
    window.removeEventListener("scroll", this.handleViewportChange, true);
    this.host.dispose();
  }

  /** Adapt Porcelain <-> Obsidian material smoothly to the actual rendered lightness behind the logo. */
  setBackdropLuminance(lum: number | null): void {
    if (this.host.disposed || this.forceTheme) return;
    const isInitial = this.backdropLuminance === null;
    this.backdropLuminance = lum;
    const nextObs = resolveAdaptiveObsidian(lum, this.adaptiveObsidian, this.isLightTheme);
    if (nextObs === this.adaptiveObsidian && !isInitial) return;
    this.adaptiveObsidian = nextObs;
    if (isInitial) {
      this.spring[16] = nextObs !== this.isLightTheme ? 1 : 0;
      this.spring[17] = 0;
    }
    this.host.wake();
  }

  private resolveLightTheme(): boolean {
    if (this.forceTheme === "light") return true;
    if (this.forceTheme === "dark") return false;
    return detectLightTheme();
  }

  private syncTheme(): void {
    const next = this.resolveLightTheme();
    if (next === this.isLightTheme) return;
    const prevObs = this.adaptiveObsidian;
    this.isLightTheme = next;
    if (this.backdropLuminance === null) {
      this.adaptiveObsidian = next;
      this.spring[16] = 0;
    } else {
      // Preserve visual Obsidian/Porcelain continuity when OS theme flips while over content.
      this.spring[16] = prevObs !== next ? 1 : 0;
    }
    this.spring[17] = 0;
    this.host.wake();
  }

  private syncSize(): void {
    if (this.host.disposed) return;
    const rect = this.canvas.getBoundingClientRect();
    this.cachedRect = rect;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    syncCanvasPixelSize(
      this.canvas,
      Math.max(2, Math.round(rect.width * dpr)),
      Math.max(2, Math.round(rect.height * dpr)),
    );
    this.host.wake();
  }

  private readonly handleViewportChange = (): void => {
    this.cachedRect = null;
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    this.mouseX = e.clientX;
    this.mouseY = e.clientY;
    this.mouseInside = true;
    const rect = this.cachedRect ?? this.canvas.getBoundingClientRect();
    this.cachedRect = rect;
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const near = Math.hypot(e.clientX - cx, e.clientY - cy) <= PROXIMITY_RADIUS + 48;
    if (!near && !this.wasNearPointer) return;
    this.wasNearPointer = near;
    this.host.wake();
  };

  private readonly handlePointerLeave = (): void => {
    this.mouseInside = false;
    if (!this.wasNearPointer) return;
    this.wasNearPointer = false;
    this.host.wake();
  };

  private fillInput(icon: ToolbarMeshPack["icons"][number]): void {
    const rect = this.mouseInside ? (this.cachedRect ?? this.canvas.getBoundingClientRect()) : null;
    if (rect) this.cachedRect = rect;
    const hasPtr = rect !== null && rect.width >= 1 && rect.height >= 1;
    let dx = 0;
    let dy = 0;
    let span = 28;
    if (hasPtr) {
      dx = this.mouseX - (rect.left + rect.width * 0.5);
      dy = this.mouseY - (rect.top + rect.height * 0.5);
      span = Math.max(28, rect.width * 0.85);
    }
    this.input.set([
      hasPtr ? 1 : 0,
      dx,
      dy,
      span,
      PROXIMITY_RADIUS,
      0,
      this.adaptiveObsidian !== this.isLightTheme ? 1 : 0,
      this.initialized ? 0 : 1,
      icon.chunkStart,
      icon.chunkCount,
      icon.rEst,
      this.canvas.width,
    ]);
  }

  private renderFrame(gpu: ToolbarGpuState, dt: number): boolean {
    const icon = this.asset.icons[0];
    if (!icon || this.canvas.width < 2 || this.canvas.height < 2) return false;
    this.fillInput(icon);
    const moving = logo3dStepAndPack(this.spring, this.input, dt, this.instData);
    this.initialized = true;
    this.globalsData.set([this.isLightTheme ? 1 : 0, 0, 0, 0, this.shadowOpacity, SHADOW_SOFTNESS, 0, 0]);
    this.host.submit(gpu, this.globalsData, this.instData, 1);
    return moving;
  }
}

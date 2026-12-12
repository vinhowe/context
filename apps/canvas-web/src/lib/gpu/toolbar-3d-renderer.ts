import toolbarAssetRaw from "#lib/gpu/toolbar-icons-bezier.json";
import { buildToolbarMeshPack, type ToolbarMeshPack } from "#lib/gpu/toolbar-3d-mesh";
import { Chrome3DSurfaceHost } from "#lib/gpu/toolbar-3d-pass";
import { stepAndPackIcon } from "#lib/gpu/toolbar-3d-physics";
import { createToolbarGpuState } from "#lib/gpu/toolbar-3d-setup";
import {
  type ButtonMetric,
  createIconSpring,
  detectLightTheme,
  type IconSpring,
  SHADOW_OPACITY,
  SHADOW_SOFTNESS,
  type ToolbarGpuState,
} from "#lib/gpu/toolbar-3d-types";
import { syncCanvasPixelSize } from "#lib/gpu/webgpu-pipelines";
import { ensureCanvasWasm } from "#lib/wasm/init";

export interface Toolbar3DInitOptions {
  readonly canvas: HTMLCanvasElement;
  readonly dockEl: HTMLElement;
  readonly getButtons: () => readonly (HTMLButtonElement | null)[];
  readonly initialActiveIdx: number;
}

export class Toolbar3DRenderer {
  private readonly asset: ToolbarMeshPack;
  private readonly host: Chrome3DSurfaceHost;
  private readonly canvas: HTMLCanvasElement;
  private readonly dockEl: HTMLElement;
  private readonly getButtons: () => readonly (HTMLButtonElement | null)[];

  private readonly instData: Float32Array;
  private readonly globData = new Float32Array(8);
  private readonly springs: IconSpring[];
  private metrics: ButtonMetric[] = [];
  private canvasCssW = 1;
  private canvasCssH = 1;
  private dockBounds = { left: 0, top: 0, right: 0, bottom: 0 };

  private activeIdx = 0;
  private hoverIdx = -1;
  private isLightTheme = detectLightTheme();
  private mouseX = 0;
  private mouseY = 0;
  private mouseNear = false;

  private constructor(asset: ToolbarMeshPack, gpu: ToolbarGpuState, opts: Toolbar3DInitOptions) {
    this.asset = asset;
    this.canvas = opts.canvas;
    this.dockEl = opts.dockEl;
    this.getButtons = opts.getButtons;
    this.activeIdx = opts.initialActiveIdx;

    const n = asset.icons.length;
    this.instData = new Float32Array(n * 24);
    this.springs = Array.from({ length: n }, createIconSpring);
    const activeSpring = this.springs[this.activeIdx];
    if (activeSpring) {
      activeSpring.lift.v = 0.35;
      activeSpring.yOff.v = -3.0;
      activeSpring.scale.v = 1.04;
      activeSpring.inv.v = 1.0;
      activeSpring.awake.v = 1.0;
    }

    this.host = new Chrome3DSurfaceHost({
      canvas: opts.canvas,
      resizeTarget: opts.dockEl,
      pack: asset,
      initialGpu: gpu,
      onResize: () => this.syncLayout(),
      onThemeChange: () => this.syncTheme(),
      onFrame: (activeGpu, dt) => this.renderFrame(activeGpu, dt),
    });

    window.addEventListener("resize", this.handleWindowResize);
    window.addEventListener("pointermove", this.handlePointerMove, { passive: true });
    window.addEventListener("pointerup", this.handlePointerUp, { passive: true });
    window.addEventListener("pointerleave", this.handlePointerLeave, { passive: true });

    this.syncLayout();
    this.host.wake();
  }

  static async create(opts: Toolbar3DInitOptions): Promise<Toolbar3DRenderer | null> {
    await ensureCanvasWasm();
    const pack = buildToolbarMeshPack(JSON.stringify(toolbarAssetRaw));
    const gpu = await createToolbarGpuState(opts.canvas, pack);
    return gpu ? new Toolbar3DRenderer(pack, gpu, opts) : null;
  }

  setActiveIndex(idx: number): void {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    const sp = this.springs[idx];
    if (sp) sp.lift.vel += 1.4;
    this.host.wake();
  }

  setHoverIndex(idx: number): void {
    if (idx === this.hoverIdx) return;
    this.hoverIdx = idx;
    this.host.wake();
  }

  setPressed(idx: number, pressed: boolean): void {
    const sp = this.springs[idx];
    if (!sp || sp.pressed === pressed) return;
    sp.pressed = pressed;
    this.host.wake();
  }

  syncLayout(): void {
    if (this.host.disposed) return;
    const btns = this.getButtons();
    const dr = this.dockEl.getBoundingClientRect();
    if (dr.width < 1 || dr.height < 1) return;

    const firstBtn = btns.find((b): b is HTMLButtonElement => b !== null);
    const btnWidth = firstBtn ? firstBtn.getBoundingClientRect().width : 52;
    // Scale 3D icon to ~88% of the compact tile (46px inside 52px desktop tile, 35px on compact mobile)
    const iconSize = Math.max(30, Math.round(btnWidth * 0.88));
    const sideBleed = Math.round(iconSize * 0.65);
    const topBleed = iconSize;
    const cw = Math.ceil(dr.width + sideBleed * 2);
    const ch = Math.ceil(dr.height + topBleed + sideBleed);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.style.left = `${-sideBleed}px`;
    this.canvas.style.top = `${-topBleed}px`;
    this.canvas.style.width = `${cw}px`;
    this.canvas.style.height = `${ch}px`;
    syncCanvasPixelSize(this.canvas, Math.max(1, Math.round(cw * dpr)), Math.max(1, Math.round(ch * dpr)));

    const cRect = this.canvas.getBoundingClientRect();
    this.canvasCssW = Math.max(1, cRect.width);
    this.canvasCssH = Math.max(1, cRect.height);
    this.dockBounds = { left: dr.left, top: dr.top, right: dr.right, bottom: dr.bottom };
    this.metrics = btns.map((b) => this.measureButton(b, cRect, iconSize * 1.28));
    this.host.wake();
  }

  dispose(): void {
    if (this.host.disposed) return;
    window.removeEventListener("resize", this.handleWindowResize);
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("pointerleave", this.handlePointerLeave);
    this.host.dispose();
  }

  private measureButton(b: HTMLButtonElement | null, cRect: DOMRect, quadSz: number): ButtonMetric {
    if (!b) return { cx: 0, cy: 0, quadSz: 0, pageCx: 0, pageCy: 0, size: 1 };
    const r = b.getBoundingClientRect();
    const pageCx = r.left + r.width * 0.5;
    const pageCy = r.top + r.height * 0.5;
    return { cx: pageCx - cRect.left, cy: pageCy - cRect.top, quadSz, pageCx, pageCy, size: Math.max(1, r.width) };
  }

  private syncTheme(): void {
    const next = detectLightTheme();
    if (next !== this.isLightTheme) {
      this.isLightTheme = next;
      this.host.wake();
    }
  }

  private readonly handleWindowResize = (): void => this.syncLayout();

  private readonly handlePointerMove = (e: PointerEvent): void => {
    this.mouseX = e.clientX;
    this.mouseY = e.clientY;
    const pad = 290;
    const near =
      e.clientX >= this.dockBounds.left - pad &&
      e.clientX <= this.dockBounds.right + pad &&
      e.clientY >= this.dockBounds.top - pad &&
      e.clientY <= this.dockBounds.bottom + pad;
    if (near || this.mouseNear) {
      this.mouseNear = near;
      this.host.wake();
    }
  };

  private readonly handlePointerUp = (): void => {
    let released = false;
    for (const sp of this.springs) {
      if (sp.pressed) {
        sp.pressed = false;
        released = true;
      }
    }
    if (released) this.host.wake();
  };

  private readonly handlePointerLeave = (): void => {
    if (this.mouseNear || this.hoverIdx !== -1) {
      this.mouseNear = false;
      this.hoverIdx = -1;
      this.host.wake();
    }
  };

  private renderFrame(gpu: ToolbarGpuState, dt: number): boolean {
    if (this.metrics.length === 0) return false;
    // Match dock to canvas: dark canvas -> dark pods (0.0), light canvas -> white pods (1.0)
    // Active icon smoothly inverts material (inv=1) on its inverted active tile
    this.globData[0] = this.isLightTheme ? 1.0 : 0.0;
    this.globData[4] = SHADOW_OPACITY;
    this.globData[5] = SHADOW_SOFTNESS;

    const moving = this.stepAllIcons(
      {
        mouseX: this.mouseX,
        mouseY: this.mouseY,
        mouseNear: this.mouseNear,
        activeIdx: this.activeIdx,
        hoverIdx: this.hoverIdx,
        canvasCssW: this.canvasCssW,
        canvasCssH: this.canvasCssH,
        canvasPxW: this.canvas.width,
      },
      dt,
    );
    this.host.submit(gpu, this.globData, this.instData, this.asset.icons.length);
    return moving;
  }

  private stepAllIcons(ptr: Parameters<typeof stepAndPackIcon>[1], dt: number): boolean {
    let moving = false;
    for (const [index, icon] of this.asset.icons.entries()) {
      const spring = this.springs[index];
      const metric = this.metrics[index];
      if (!spring || !metric || metric.quadSz <= 0) {
        const o = index * 24;
        this.instData[o + 2] = 0;
        this.instData[o + 3] = 0;
        continue;
      }
      if (stepAndPackIcon({ index, icon, spring, metric, out: this.instData }, ptr, dt)) {
        moving = true;
      }
    }
    return moving;
  }
}

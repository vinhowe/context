import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CanvasFrameProfiler, createCameraProjectionScheduler } from "./canvas-perf.ts";
import type { CanvasOverlaySnapshot } from "./canvas-projection.ts";
import { computeMipLevelCount, GpuMipmapGenerator } from "./gpu/mipmap.ts";
import { createPipeline } from "./gpu/webgpu-helpers.ts";
import type { GpuDeviceLike } from "./gpu/webgpu-types.ts";
import {
  frameBarColor,
  isPerfHudDevEnvironment,
  PERF_HUD_STORAGE_KEY,
  readPerfHudEnabled,
  writePerfHudEnabled,
} from "./perf-hud.ts";
import { computeHitchMetrics, createPerfBeaconFlusher, inferDisplayRefresh } from "./perf-telemetry.ts";
import { EMPTY_SELECTION_OVERLAY } from "./wasm/types.ts";

const EMPTY_VIEW: CanvasOverlaySnapshot = {
  remotePeers: [],
  visibleSections: [],
  visibleConnectors: [],
  selectionOverlay: EMPTY_SELECTION_OVERLAY,
  editSession: null,
  semanticNodes: [],
};

void describe("Desktop pan/zoom perf: frame profiler, camera projection scheduler & GPU mipmaps", () => {
  void it("tracks ring-buffer frame-phase percentiles and slow-frame counts cleanly", () => {
    const prof = new CanvasFrameProfiler();
    const gaps = [8, 8, 8.5, 9, 12, 20];
    let t = 1000;
    for (const g of gaps) {
      t += g;
      prof.record({ nowMs: t, wasmPrepMs: 1.5, gpuRenderMs: 2.0, cpuMs: 3.5 });
    }
    const s = prof.summary();
    assert.equal(s.frames, 6);
    assert.equal(s.over10ms, 2);
    assert.equal(s.over16ms, 1);
    assert.equal(s.maxFrameMs, 20);
    assert.equal(s.avgWasmPrepMs, 1.5);
    assert.equal(s.avgGpuRenderMs, 2);
    prof.reset();
    assert.equal(prof.summary().frames, 0);
  });

  void it("skips inactive WASM JSON overlay refreshes during active pan/zoom and flushes once on settle", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let zoom = 1.0;
    let zoomUpdates = 0;
    let fullRefreshes = 0;
    let editReads = 0;
    let view = EMPTY_VIEW;
    const bridge = {
      canvas: { cameraZoom: () => zoom },
      readActiveEditSession: () => {
        editReads++;
        return null;
      },
      readVisibleSections: () => [],
      readVisibleConnectors: () => [],
      readSelectionOverlay: () => ({ ...EMPTY_VIEW.selectionOverlay, hover_cursor: "grab" }),
    } as never;

    const sched = createCameraProjectionScheduler({
      getBridge: () => bridge,
      getCanvasEl: () => ({ clientWidth: 1000, clientHeight: 800 }) as HTMLCanvasElement,
      getView: () => view,
      setView: (next) => (view = next),
      setZoomPercent: () => zoomUpdates++,
      getEditState: () => ({
        isEditingAny: false,
        editingSectionId: null,
        editingConnectorId: null,
        hasActiveWidget: false,
      }),
      refreshWidgets: () => undefined,
      refreshFullOverlay: () => fullRefreshes++,
    });

    // Rapid 120Hz zoom burst at rest: zero full overlay refreshes, throttled zoom HUD
    for (let i = 0; i < 10; i++) {
      zoom = 1.0 + i * 0.1;
      sched.onCameraMoved();
    }
    assert.equal(fullRefreshes, 0);
    assert.equal(editReads, 0);
    assert.equal(zoomUpdates, 1);

    // Advance past 120ms settle debounce -> flushes exact final zoom & 1 overlay refresh
    t.mock.timers.tick(150);
    assert.equal(fullRefreshes, 1);
    assert.equal(zoomUpdates, 2);

    // Hover updates view only when cursor changes
    const prevView = view;
    sched.onHoverChanged();
    assert.notEqual(view, prevView);
    const updatedView = view;
    sched.onHoverChanged();
    assert.equal(view, updatedView);
    sched.dispose();
  });

  void it("computes full mipmap counts and encodes mipLevelCount - 1 GPU downsample passes", () => {
    assert.equal(computeMipLevelCount(1, 1), 1);
    assert.equal(computeMipLevelCount(3072, 1728), 12);
    assert.equal(computeMipLevelCount(512, 256), 10);

    let drawCalls = 0;
    let submits = 0;
    const views: ({ baseMipLevel?: number; mipLevelCount?: number } | undefined)[] = [];
    const device = {
      queue: {
        writeBuffer: () => undefined,
        writeTexture: () => undefined,
        copyExternalImageToTexture: () => undefined,
        submit: () => submits++,
      },
      createShaderModule: () => ({}),
      createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBuffer: (d: { size: number }) => ({ size: d.size, destroy: () => undefined }),
      createTexture: (d: { size: [number, number] }) => ({
        width: d.size[0],
        height: d.size[1],
        createView: () => ({}),
        destroy: () => undefined,
      }),
      createSampler: () => ({}),
      createBindGroup: (d: unknown) => d,
      createCommandEncoder: () => ({
        beginRenderPass: () => ({
          setPipeline: () => undefined,
          setBindGroup: () => undefined,
          draw: () => drawCalls++,
          end: () => undefined,
        }),
        finish: () => ({}),
      }),
      destroy: () => undefined,
    } as unknown as GpuDeviceLike;

    const tex = {
      width: 64,
      height: 64,
      createView: (d?: { baseMipLevel?: number; mipLevelCount?: number }) => {
        views.push(d);
        return {};
      },
      destroy: () => undefined,
    };

    const gen = new GpuMipmapGenerator(device);
    const levels = computeMipLevelCount(64, 64);
    assert.equal(levels, 7);
    gen.generate(tex, "rgba16float", levels);
    assert.equal(drawCalls, 6);
    assert.equal(submits, 1);
    assert.deepEqual(views[0], { baseMipLevel: 0, mipLevelCount: 1 });
    assert.deepEqual(views[1], { baseMipLevel: 1, mipLevelCount: 1 });
  });

  void it("produces chronological 64-frame spike snapshots across ring wrap-around and detects idle", () => {
    const prof = new CanvasFrameProfiler();
    let t = 5000;
    // Push 130 frames (> RING_CAPACITY=120) with two stutter spikes near the tail
    for (let i = 0; i < 130; i++) {
      const gap = i === 125 ? 28 : i === 128 ? 19.5 : 8.3;
      t += gap;
      prof.record({ nowMs: t, wasmPrepMs: 1.0, gpuRenderMs: 1.5, cpuMs: 2.5 });
    }
    const activeSnap = prof.snapshot(t + 10);
    assert.equal(activeSnap.isIdle, false);
    assert.equal(activeSnap.samples.length, 64);
    assert.equal(activeSnap.stutterCount, 2);
    assert.equal(activeSnap.maxFrameMs, 28);
    assert.equal(activeSnap.samples[59], 28);
    assert.equal(activeSnap.samples[62], 19.5);
    assert.ok(activeSnap.fps >= 70 && activeSnap.fps <= 130);

    // Idle after 350ms gap preserves spike history while zeroing FPS
    const idleSnap = prof.snapshot(t + 500);
    assert.equal(idleSnap.isIdle, true);
    assert.equal(idleSnap.fps, 0);
    assert.equal(idleSnap.stutterCount, 2);
    assert.equal(idleSnap.samples.length, 64);
  });

  void it("resolves dev defaults, localStorage overrides, and spike bar colors", () => {
    assert.equal(isPerfHudDevEnvironment({ dev: true, hostname: "ctx.example.test" }), true);
    assert.equal(isPerfHudDevEnvironment({ dev: false, hostname: "ctx-dev.example.test" }), true);
    assert.equal(isPerfHudDevEnvironment({ dev: false, hostname: "localhost" }), true);
    assert.equal(
      isPerfHudDevEnvironment({ dev: false, hostname: "", apiBaseUrl: "https://ctx-dev.example.test" }),
      true,
    );
    assert.equal(
      isPerfHudDevEnvironment({
        dev: false,
        hostname: "sidebar",
        protocol: "https:",
        apiBaseUrl: "/canvas-proxy",
        wsBaseUrl: "wss://ctx-dev.example.test",
      }),
      true,
    );
    assert.equal(isPerfHudDevEnvironment({ dev: false, hostname: "sidebar", protocol: "app:" }), true);
    assert.equal(
      isPerfHudDevEnvironment({
        dev: false,
        hostname: "ctx.example.test",
        protocol: "https:",
        apiBaseUrl: "https://ctx.example.test",
      }),
      false,
    );

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    assert.equal(readPerfHudEnabled(storage, true), true);
    assert.equal(readPerfHudEnabled(storage, false), false);
    writePerfHudEnabled(storage, false);
    assert.equal(store.get(PERF_HUD_STORAGE_KEY), "0");
    assert.equal(readPerfHudEnabled(storage, true), false);
    writePerfHudEnabled(storage, true);
    assert.equal(readPerfHudEnabled(storage, false), true);

    assert.notEqual(frameBarColor(8), frameBarColor(12));
    assert.notEqual(frameBarColor(12), frameBarColor(22));
    // 120Hz budget flags 15ms frames as red while 60Hz budget treats them as amber
    assert.equal(frameBarColor(15, 8.33), frameBarColor(22, 16.67));
    assert.notEqual(frameBarColor(15, 8.33), frameBarColor(15, 16.67));
  });

  void it("computes 120Hz hitch ratio (ms/s) and worst-1s sliding window", () => {
    assert.equal(inferDisplayRefresh([8.3, 8.3, 8.4, 8.3, 18.0]).refreshHz, 120);
    assert.equal(inferDisplayRefresh([16.6, 16.7, 16.6, 16.8, 30.0]).refreshHz, 60);

    const hm = computeHitchMetrics([8.3, 8.3, 8.3, 28.33, 8.3, 8.3], 8.33);
    assert.equal(hm.hitchFrames, 1);
    assert.ok(hm.hitchMsPerSec > 200);
    assert.ok(hm.worst1sHitchMsPerSec >= 19.9 && hm.worst1sHitchMsPerSec <= 20.1);
  });

  void it("tracks input latency, LoAF attribution, issue context & throttled beacons", () => {
    const prof = new CanvasFrameProfiler();
    let t = 10_000;
    for (let i = 0; i < 60; i++) {
      t += 8.33;
      prof.record({ nowMs: t, wasmPrepMs: 1.4, gpuRenderMs: 1.8, cpuMs: 3.2, zoom: 1.75 });
    }
    t += 28.33;
    prof.noteInput(t - 9.0, "pan_zoom");
    prof.noteGpuExec(18.4);
    prof.record({
      nowMs: t,
      wasmPrepMs: 1.4,
      gpuRenderMs: 1.8,
      cpuMs: 3.2,
      zoom: 1.75,
      renderPhase: "acq=15ms enc=2ms",
    });
    prof.noteLoaf(t + 5, 52, "wheel:input.ts (48ms)");

    const hitches = prof.hitches();
    assert.equal(hitches.length, 1);
    const first = hitches[0]!;
    assert.equal(first.gesture, "pan_zoom");
    assert.ok(first.inputMs > 5);
    assert.equal(first.loafScript, "wheel:input.ts (48ms)");
    assert.equal(first.renderPhase, "acq=15ms enc=2ms");

    const issueLine =
      prof.formatIssueContext(
        {
          surfaceFormat: "rgba16float",
          toneMappingMode: "extended",
          gpuErrorCount: 1,
          lastGpuError: "validation boom",
        },
        "agentic-3d-demo-lab",
      ) ?? "";
    assert.ok(issueLine.includes("120Hz"));
    assert.ok(issueLine.includes("pan_zoom"));
    assert.ok(issueLine.includes("wheel:input.ts"));
    assert.ok(issueLine.includes("rgba16float/hdr"));
    assert.ok(issueLine.includes("err=1"));
    assert.ok(issueLine.includes("run: pnpm perf --board agentic-3d-demo-lab"));

    const beacon = prof.buildBeacon({
      platform: "sidebar",
      commit: "deadbeef",
      boardId: "home",
      gpu: { gpuErrorCount: 1, lastGpuError: "validation boom", failedLiveUploads: 2 },
    });
    assert.ok(beacon);
    assert.equal(beacon.refresh_hz, 120);
    assert.equal(beacon.top_hitches.length, 1);
    assert.equal(beacon.gpu_error_count, 1);
    assert.equal(beacon.failed_live_uploads, 2);
    assert.equal(beacon.p95_gpu_exec_ms, 18.4);
    assert.equal(beacon.top_hitches[0]?.render_phase, "acq=15ms enc=2ms");

    const sent: string[] = [];
    const flusher = createPerfBeaconFlusher({
      isGuest: () => false,
      resetWindow: () => prof.markBeaconFlushed(),
      buildBeacon: () => prof.buildBeacon({ platform: "sidebar", commit: "deadbeef", boardId: "home" }),
      send: (_url, body) => sent.push(body),
    });
    assert.equal(flusher.flushNow(false), true);
    assert.equal(sent.length, 1);
    assert.equal(flusher.flushNow(false), false);
    // Even a forced flush after markBeaconFlushed sends nothing until >= 4 new frames arrive
    assert.equal(flusher.flushNow(true), false);
    assert.equal(prof.hitches().length, 1); // HUD still retains hitch history
    flusher.dispose();
  });

  void it("ignores demand-driven RAF sleep gaps via noteWakeFromIdle while catching genuinely slow wake frames", () => {
    const prof = new CanvasFrameProfiler();
    let t = 5000;
    for (let i = 0; i < 6; i++) {
      t += 8.33;
      prof.record({ nowMs: t, wasmPrepMs: 0.4, gpuRenderMs: 0.3, cpuMs: 0.7 });
    }
    // Simulate 220ms demand-driven sleep between resting live-frame paints
    t += 220;
    prof.noteWakeFromIdle();
    prof.record({ nowMs: t, wasmPrepMs: 0.4, gpuRenderMs: 0.2, cpuMs: 0.6 });
    assert.equal(prof.hitches().length, 0);

    // A genuinely slow wake frame (cpuMs = 26ms) IS still recorded as a hitch
    t += 220;
    prof.noteWakeFromIdle();
    prof.record({ nowMs: t, wasmPrepMs: 14.0, gpuRenderMs: 12.0, cpuMs: 26.0 });
    assert.equal(prof.hitches().length, 1);
    assert.equal(prof.hitches()[0]?.gapMs, 26);

    // A 320ms compositor stall while RAF is armed (no noteWakeFromIdle) IS recorded instead of dropped
    t += 320;
    prof.record({ nowMs: t, wasmPrepMs: 0.5, gpuRenderMs: 0.5, cpuMs: 1.0 });
    assert.equal(prof.hitches().length, 2);
    assert.equal(prof.hitches()[0]?.gapMs, 320);

    // A 90ms main-thread input stall across a wake boundary IS recorded via EventLatency
    t += 220;
    prof.noteWakeFromIdle();
    prof.noteInput(t - 91, "pan_zoom");
    prof.record({ nowMs: t, wasmPrepMs: 0.4, gpuRenderMs: 0.6, cpuMs: 1.0 });
    assert.equal(prof.hitches().length, 3);
    assert.equal(prof.hitches()[0]?.gapMs, 90);

    // Snapshot FPS is bounded by inferred display refresh rate (never bogus 240 FPS on 60/120Hz)
    const snap = prof.snapshot(t + 5);
    assert.ok(snap.fps <= snap.refreshHz);
  });

  void it("separates genuine >45ms idle pauses from missed 60Hz vsyncs and tags raf vs idle attribution", () => {
    const prof = new CanvasFrameProfiler();
    let t = 2000;
    for (let i = 0; i < 6; i++) {
      prof.noteWakeFromIdle(t - 4, 12);
      prof.record({ nowMs: t, wasmPrepMs: 0.8, gpuRenderMs: 1.2, cpuMs: 2.0 });
      t += 16.67;
    }
    assert.equal(prof.hitches().length, 0);

    // Genuine 55ms pause with normal 28ms macOS wheel timestamp offset: 0 hitches & stays 60Hz
    const sched1 = t + 55;
    prof.noteInput(sched1 - 22, "pan_zoom");
    prof.noteWakeFromIdle(sched1, 55);
    prof.record({ nowMs: sched1 + 7, wasmPrepMs: 0.8, gpuRenderMs: 1.2, cpuMs: 2.0 });
    assert.equal(prof.hitches().length, 0);
    assert.equal(prof.summary().refreshHz, 60);

    // Continuous pan where RAF itself was 26ms late after schedule() -> tagged raf=26ms idle=6ms
    const prevEnd = sched1 + 7;
    prof.noteWakeFromIdle(prevEnd + 6, 6);
    prof.record({ nowMs: prevEnd + 34, wasmPrepMs: 0.8, gpuRenderMs: 1.2, cpuMs: 2.0 });
    assert.equal(prof.hitches().length, 1);
    assert.equal(prof.hitches()[0]?.renderPhase, "raf=26ms idle=6ms");

    // Continuous pan where wheel arrived 27ms late and RAF ran promptly -> tagged raf=4ms idle=27ms
    const prevEnd2 = prevEnd + 34;
    prof.noteWakeFromIdle(prevEnd2 + 27, 27);
    prof.record({ nowMs: prevEnd2 + 33, wasmPrepMs: 0.8, gpuRenderMs: 1.2, cpuMs: 2.0 });
    assert.equal(prof.hitches().length, 2);
    assert.equal(prof.hitches()[0]?.renderPhase, "raf=4ms idle=27ms");

    // Stale gesture expires after >350ms idle so later background wakes aren't mislabeled as pan_zoom
    const later = prevEnd2 + 500;
    prof.noteWakeFromIdle(later, 500);
    prof.record({ nowMs: later + 28, wasmPrepMs: 1, gpuRenderMs: 27, cpuMs: 28 });
    assert.equal(prof.hitches()[0]?.gesture, "other");
  });

  void it("coalesces drag overlay reads to once per frame and caches WebGPU pipelines across HDR/SDR toggles", () => {
    let selReads = 0;
    let fullRefreshes = 0;
    let view = EMPTY_VIEW;
    const bridge = {
      canvas: { cameraZoom: () => 1 },
      readActiveEditSession: () => null,
      readVisibleSections: () => [],
      readVisibleConnectors: () => [],
      readSelectionOverlay: () => {
        selReads++;
        return { ...EMPTY_VIEW.selectionOverlay, selected_ids: ["n1"] };
      },
    } as never;
    const sched = createCameraProjectionScheduler({
      getBridge: () => bridge,
      getCanvasEl: () => ({ clientWidth: 800, clientHeight: 600 }) as HTMLCanvasElement,
      getView: () => view,
      setView: (next) => (view = next),
      setZoomPercent: () => undefined,
      getEditState: () => ({
        isEditingAny: false,
        editingSectionId: null,
        editingConnectorId: null,
        hasActiveWidget: false,
      }),
      refreshWidgets: () => undefined,
      refreshFullOverlay: () => fullRefreshes++,
    });
    for (let i = 0; i < 8; i++) sched.onDragMoved();
    assert.equal(selReads, 0);
    sched.flushDragOverlay();
    assert.equal(selReads, 1);
    assert.equal(fullRefreshes, 0);
    assert.deepEqual(view.selectionOverlay.selected_ids, ["n1"]);
    sched.flushDragOverlay();
    assert.equal(selReads, 1);
    sched.dispose();

    let modCalls = 0;
    let pipeCalls = 0;
    const device = {
      createShaderModule: () => ({ id: ++modCalls }),
      createRenderPipeline: () => ({ id: ++pipeCalls, getBindGroupLayout: () => ({}) }),
    } as unknown as GpuDeviceLike;
    const sdr1 = createPipeline(device, "fn vs_main(){} fn fs_main(){}", "bgra8unorm", "straight");
    const hdr1 = createPipeline(device, "fn vs_main(){} fn fs_main(){}", "rgba16float", "straight");
    const sdr2 = createPipeline(device, "fn vs_main(){} fn fs_main(){}", "bgra8unorm", "straight");
    const hdr2 = createPipeline(device, "fn vs_main(){} fn fs_main(){}", "rgba16float", "straight");
    assert.equal(modCalls, 1);
    assert.equal(pipeCalls, 2);
    assert.equal(sdr1, sdr2);
    assert.equal(hdr1, hdr2);
  });

  void it("retains the worst early hitch across a 120-frame beacon window even after >20 smaller hitches", () => {
    const prof = new CanvasFrameProfiler();
    let t = 1000;
    for (let i = 0; i < 6; i++) {
      prof.record({ nowMs: t, wasmPrepMs: 0.5, gpuRenderMs: 0.5, cpuMs: 1.0, zoom: 0.2 });
      t += 8.33;
    }
    // Early 150ms spike
    t += 141.67;
    prof.record({ nowMs: t, wasmPrepMs: 60, gpuRenderMs: 2, cpuMs: 62, zoom: 0.11 });
    // Followed by 25 smaller 18ms hitches that would evict the 150ms spike from a 20-item FIFO
    for (let i = 0; i < 25; i++) {
      t += 18;
      prof.record({ nowMs: t, wasmPrepMs: 2, gpuRenderMs: 1, cpuMs: 3, zoom: 0.5 });
    }
    const beacon = prof.buildBeacon({ platform: "sidebar", boardId: "b1" });
    assert.ok(beacon);
    assert.equal(beacon.max_frame_ms, 150);
    const worst = beacon.top_hitches[0];
    assert.ok(worst);
    assert.equal(worst.gap_ms, 150);
    assert.equal(worst.wasm_ms, 60);
    prof.markBeaconFlushed();
    for (let i = 0; i < 5; i++) {
      t += 8.33;
      prof.record({ nowMs: t, wasmPrepMs: 0.5, gpuRenderMs: 0.5, cpuMs: 1.0, zoom: 1.0 });
    }
    const next = prof.buildBeacon({ platform: "sidebar", boardId: "b1" });
    assert.ok(next);
    assert.equal(next.top_hitches.length, 0);
  });
});

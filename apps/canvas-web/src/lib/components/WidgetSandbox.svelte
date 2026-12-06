<script lang="ts">
  import { watch } from "@context/ui";
  import { onDestroy, untrack } from "svelte";
  import type { LiveHtmlInCanvasHost } from "#lib/canvas-widget-bindings";
  import { needsCaptureElementCanvasScaleShim } from "#lib/gpu/html-in-canvas";
  import {
    attachLiveDrawableActivityListeners,
    attachLiveIframeRepaintObservers,
    createLiveDrawableHost,
    type LiveDrawableHost,
    syncLiveDrawableGeometry,
  } from "#lib/gpu/html-in-canvas-live";
  import type { DrawableActivityTier } from "#lib/gpu/live-drawable-scheduler";
  import { computeLiveDrawableSlice, type LiveDrawableSlice } from "#lib/gpu/live-drawable-slice";
  import { getHostRefreshHz, subscribeHostRefreshHz } from "#lib/host-refresh";
  import { parseWidgetPostMessage, type VisibleWidget, type WidgetPostMessage } from "#lib/wasm/widget-types";
  import {
    parseWidgetPointerMessage,
    parseWidgetWheelMessage,
    projectWidgetPointToCanvas,
    unscaleWidgetWheelDeltas,
    type WidgetPointerPayload,
    type WidgetWheelPayload,
  } from "#lib/widget-live-budget";
  import { buildWidgetSrcdoc, createWidgetWatchdog, parseWidgetStateJson } from "#lib/widget-session";

  interface Props {
    widget: VisibleWidget;
    nonce: number;
    interactive: boolean;
    cameraMoving?: boolean | undefined;
    yielded?: boolean | undefined;
    liveInCanvas?: boolean | undefined;
    liveCanvasHost?: LiveHtmlInCanvasHost | undefined;
    getWidgetHtml?: ((nodeId: string) => string | null) | undefined;
    onWheel?: ((widget: VisibleWidget, wheel: WidgetWheelPayload) => void) | undefined;
    onPointer?: ((widget: VisibleWidget, pt: WidgetPointerPayload) => void) | undefined;
    onMessage: (nodeId: string, raw: unknown) => boolean;
    onTimeout: (nodeId: string) => void;
  }

  const p: Props = $props();

  let domIframeEl: HTMLIFrameElement | undefined = $state();
  let liveHostPair: LiveDrawableHost | undefined = $state.raw();
  const widgetId = $derived(p.widget.node_id);
  const iframeEl = $derived(p.liveInCanvas ? liveHostPair?.iframe : domIframeEl);
  let isReady = $state(false);
  let pointerActive = $state(false);
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  let readyRaf: number | null = null;
  let stopRepaintObs: (() => void) | null = null;
  let loadedKey = "";
  let currentNodeId = "";
  let loadedStateJson = "";
  let lastKnownStateJson = "";
  let pendingSrcdoc: string | null = null;
  let hostLoadSeq = 0;
  let iframeLoadCount = 0;
  let activeSlice: LiveDrawableSlice | null = null;
  let viewportSize = $state.raw({ w: 1, h: 1 });
  const useSandboxHostUrl = typeof window !== "undefined" && window.location.protocol === "app:";

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
  }

  function isPauseShortcut(e: KeyboardEvent): boolean {
    return e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && e.code === "KeyP";
  }

  function handleWindowKeyDown(e: KeyboardEvent): void {
    if (!p.liveInCanvas || !isReady || !p.widget.is_selected) return;
    if (!isPauseShortcut(e) || isEditableTarget(e.target)) return;
    e.preventDefault();
    p.liveCanvasHost?.togglePaused(widgetId);
  }

  const watchdog = createWidgetWatchdog(5000, () => {
    if (currentNodeId.length > 0) {
      p.onTimeout(currentNodeId);
    }
  });

  function pushExternalState(el: HTMLIFrameElement, stateJson: string): void {
    const parsed = parseWidgetStateJson(stateJson);
    if (parsed !== null) {
      el.contentWindow?.postMessage({ type: "widgetStateUpdate", state: parsed.value }, "*");
    }
  }

  function clearReadyTimer(): void {
    if (readyTimer !== null) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
    if (readyRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(readyRaf);
      readyRaf = null;
    }
  }

  function revealAfterPaint(): void {
    clearReadyTimer();
    if (typeof requestAnimationFrame === "function") {
      readyRaf = requestAnimationFrame(() => {
        readyRaf = null;
        isReady = true;
      });
      return;
    }
    readyTimer = setTimeout(() => {
      readyTimer = null;
      isReady = true;
    }, 16);
  }

  function markWidgetReady(el: HTMLIFrameElement): void {
    if (p.liveInCanvas && p.liveCanvasHost) {
      stopRepaintObs?.();
      const id = p.widget.node_id;
      const host = p.liveCanvasHost;
      stopRepaintObs = attachLiveIframeRepaintObservers(
        el,
        () => host.notifyRepaint(id),
        () => host.notifyInteracted(id),
      );
      isReady = true;
      host.setElementReady?.(id, true);
      return;
    }
    revealAfterPaint();
  }

  function syncMessageState(el: HTMLIFrameElement, msg: WidgetPostMessage | null): void {
    if (msg === null) {
      watchdog.disarm();
      return;
    }
    if (msg.type === "ready" || msg.type === "error") {
      watchdog.disarm();
      if (msg.type === "ready") markWidgetReady(el);
    }
    if (msg.type === "widgetState") {
      lastKnownStateJson = msg.stateJson;
      loadedStateJson = msg.stateJson;
      if (p.liveInCanvas) p.liveCanvasHost?.notifyRepaint(p.widget.node_id);
    } else if (msg.type === "ready" && lastKnownStateJson !== loadedStateJson) {
      loadedStateJson = lastKnownStateJson;
      pushExternalState(el, lastKnownStateJson);
    }
  }

  function observeCanvasSize(canvas: HTMLCanvasElement, onSize: (w: number, h: number) => void): () => void {
    const push = (w: number, h: number): void => {
      if (w > 0 && h > 0) onSize(Math.round(w), Math.round(h));
    };
    push(canvas.clientWidth, canvas.clientHeight);
    if (typeof ResizeObserver === "undefined") return () => undefined;
    const ro = new ResizeObserver((entries) => {
      const box = entries.at(0)?.contentRect;
      push(box ? box.width : canvas.clientWidth, box ? box.height : canvas.clientHeight);
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }

  // Mounts imperative `<div drawable><iframe>` host inside `<canvas content="drawable">` and registers it with WebGPU HtmlInCanvasPool.
  watch(
    () => {
      const host = p.liveInCanvas ? p.liveCanvasHost : undefined;
      return { host, id: widgetId, canvas: host?.getCanvasEl() };
    },
    ({ host, id, canvas }) => {
      if (!host || !canvas) {
        liveHostPair = undefined;
        return;
      }
      const pair = createLiveDrawableHost(id, p.widget.title ?? p.widget.bundle_id);
      canvas.appendChild(pair.hostEl);
      host.registerElement(id, pair.hostEl, { waitForReady: true });
      loadedKey = "";
      activeSlice = null;
      const stopResize = observeCanvasSize(canvas, (w, h) => {
        if (w !== viewportSize.w || h !== viewportSize.h) viewportSize = { w, h };
      });
      const stopActivity = attachLiveDrawableActivityListeners(
        pair.hostEl,
        (active) => {
          pointerActive = active;
        },
        () => {
          if (p.widget.is_paused) host.setPaused(id, false);
          host.notifyInteracted(id);
        },
      );
      const onHostEnter = (e: PointerEvent): void => {
        host.notifyHoverClient?.(e.clientX, e.clientY);
      };
      pair.hostEl.addEventListener("pointerenter", onHostEnter, { passive: true });
      liveHostPair = pair;
      return () => {
        pair.hostEl.removeEventListener("pointerenter", onHostEnter);
        stopActivity();
        stopResize();
        stopRepaintObs?.();
        stopRepaintObs = null;
        host.unregisterElement(id, pair.hostEl);
        pair.hostEl.remove();
        loadedKey = "";
        activeSlice = null;
        pointerActive = false;
        if (liveHostPair === pair) liveHostPair = undefined;
      };
    },
  );

  // Selected-but-not-interacting widgets yield hit-testing to `<canvas>` so resize/rotate handles never slip into the iframe.
  const surfaceInteractive = $derived(p.interactive && isReady && (!p.widget.is_selected || p.widget.is_interacting));

  // invariant-ignore: no-unreasoned-effect -- syncs viewport-clipped slice geometry, hit-test transform, and `canvas.updateElementGeometry` for the imperatively mounted `<div drawable><iframe>`
  $effect(() => {
    const host = p.liveInCanvas ? p.liveCanvasHost : undefined;
    const canvas = host?.getCanvasEl();
    if (!host || !canvas || !liveHostPair) return;
    const nextSlice = computeLiveDrawableSlice({
      widget: p.widget,
      viewportW: viewportSize.w,
      viewportH: viewportSize.h,
      dpr: globalThis.devicePixelRatio || 1,
      cameraMoving: Boolean(p.cameraMoving),
      previous: activeSlice,
    });
    activeSlice = nextSlice;
    const rasterChanged = syncLiveDrawableGeometry(canvas, liveHostPair, p.widget, {
      interactive: surfaceInteractive,
      slice: nextSlice,
      skipGeometrySync: Boolean(p.yielded ?? p.cameraMoving),
    });
    if (rasterChanged) host.notifySliceChanged(widgetId, nextSlice.uvRect);
  });

  const isPaused = $derived(Boolean(p.widget.is_paused));
  const activityTier = $derived<DrawableActivityTier>(
    isPaused && !p.widget.is_interacting
      ? "paused"
      : p.widget.is_interacting || pointerActive
        ? "active"
        : "background",
  );

  // invariant-ignore: no-unreasoned-effect -- syncs active/background/paused scheduling tier to WebGPU HtmlInCanvasPool
  $effect(() => {
    const host = p.liveInCanvas ? p.liveCanvasHost : undefined;
    if (!host || !liveHostPair) return;
    host.setElementTier(widgetId, activityTier);
  });

  function detectDarkTheme(): boolean {
    if (typeof document === "undefined") return false;
    if (document.documentElement.classList.contains("dark")) return true;
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function loadWidgetDocument(el: HTMLIFrameElement, key: string): void {
    loadedKey = key;
    iframeLoadCount = 0;
    clearReadyTimer();
    isReady = false;
    if (p.liveInCanvas) p.liveCanvasHost?.setElementReady?.(p.widget.node_id, false);
    currentNodeId = p.widget.node_id;
    loadedStateJson = p.widget.state_json;
    lastKnownStateJson = p.widget.state_json;
    const docHtml = untrack(() =>
      buildWidgetSrcdoc({
        html: p.widget.html ?? p.getWidgetHtml?.(p.widget.node_id) ?? "",
        stateJson: p.widget.state_json,
        widgetId: p.widget.node_id,
        title: p.widget.title ?? p.widget.bundle_id,
        isDark: detectDarkTheme(),
        maxFps: p.liveInCanvas ? undefined : getHostRefreshHz(),
        shimCanvasCaptureScale:
          Boolean(p.liveInCanvas) && needsCaptureElementCanvasScaleShim(p.liveCanvasHost?.getCanvasEl()),
      }),
    );
    if (useSandboxHostUrl) {
      pendingSrcdoc = docHtml;
      hostLoadSeq += 1;
      el.src = `/__widget-sandbox.html?s=${hostLoadSeq}`;
    } else {
      el.srcdoc = docHtml;
    }
    watchdog.arm();
  }

  // invariant-ignore: no-unreasoned-effect -- upgrades sandboxed OOPIF rAF cap once the host display refresh probe resolves
  $effect(() => {
    const el = p.liveInCanvas ? undefined : domIframeEl;
    if (!el) return;
    return subscribeHostRefreshHz((hz) => {
      el.contentWindow?.postMessage({ type: "widgetFrameRate", maxFps: hz }, "*");
    });
  });

  // invariant-ignore: no-unreasoned-effect -- loads HTML into the external iframe DOM (`src`/`srcdoc`) and pushes state updates via `postMessage`
  $effect(() => {
    const el = iframeEl;
    const htmlTag = p.widget.html_hash != null ? String(p.widget.html_hash) : (p.widget.html ?? "");
    const key = `${p.widget.node_id}:${p.nonce}:${htmlTag}`;
    if (!el) return;
    if (key !== loadedKey) {
      loadWidgetDocument(el, key);
      return;
    }
    if (p.widget.state_json !== lastKnownStateJson) {
      lastKnownStateJson = p.widget.state_json;
      untrack(() => pushExternalState(el, p.widget.state_json));
    }
  });

  function isHostReadyPayload(raw: unknown): boolean {
    return typeof raw === "object" && raw !== null && (raw as { type?: unknown }).type === "widgetHostReady";
  }

  function flushPendingSrcdoc(win: Window): void {
    if (pendingSrcdoc === null) return;
    const html = pendingSrcdoc;
    pendingSrcdoc = null;
    win.postMessage({ type: "renderWidgetSrcdoc", html }, "*");
  }

  function matchWidgetWindow(event: MessageEvent<unknown>): { el: HTMLIFrameElement; win: Window } | null {
    const el = iframeEl;
    const win = el?.contentWindow;
    const expectedOrigin = p.liveInCanvas ? window.location.origin : "null";
    return el && win && event.source === win && event.origin === expectedOrigin ? { el, win } : null;
  }

  function handleEmbeddedInputMessage(data: unknown): boolean {
    const wheel = parseWidgetWheelMessage(data);
    if (wheel !== null) {
      const cssZoom = p.liveInCanvas ? (activeSlice?.rasterScale ?? 1) : 1;
      p.onWheel?.(p.widget, unscaleWidgetWheelDeltas(wheel, cssZoom));
      return true;
    }
    const ptr = parseWidgetPointerMessage(data);
    if (ptr !== null) {
      p.onPointer?.(p.widget, ptr);
      const projected = projectWidgetPointToCanvas(p.widget, ptr.x, ptr.y);
      p.liveCanvasHost?.notifyHoverPoint?.(projected.x, projected.y);
      return true;
    }
    return false;
  }

  function handleWindowMessage(event: MessageEvent<unknown>): void {
    const target = matchWidgetWindow(event);
    if (!target) return;
    if (useSandboxHostUrl && isHostReadyPayload(event.data)) {
      flushPendingSrcdoc(target.win);
      return;
    }
    if (handleEmbeddedInputMessage(event.data)) return;
    syncMessageState(target.el, parseWidgetPostMessage(event.data));
    p.onMessage(p.widget.node_id, event.data);
  }

  function handleIframeLoad(): void {
    iframeLoadCount += 1;
    const expectedLoads = useSandboxHostUrl ? 2 : 1;
    if (iframeLoadCount <= expectedLoads || !currentNodeId) return;
    if (domIframeEl) {
      if (useSandboxHostUrl) domIframeEl.src = "about:blank";
      else domIframeEl.srcdoc = "";
    }
    p.onMessage(currentNodeId, { type: "error", message: "Widget attempted unauthorized navigation" });
  }

  onDestroy(() => {
    clearReadyTimer();
    stopRepaintObs?.();
    stopRepaintObs = null;
    watchdog.disarm();
    currentNodeId = "";
    pendingSrcdoc = null;
    if (iframeEl) {
      if (useSandboxHostUrl) iframeEl.src = "about:blank";
      else iframeEl.srcdoc = "";
    }
  });
</script>

<svelte:window onmessage={handleWindowMessage} onkeydown={handleWindowKeyDown} />

<div
  data-widget-paused={isPaused && p.liveInCanvas && isReady ? "true" : undefined}
  class="group relative h-full w-full rounded-[inherit] pointer-events-none"
>
  {#if !p.liveInCanvas}
    <div
      data-canvas-embed
      role="presentation"
      onpointerenter={(e) => p.liveCanvasHost?.notifyHoverClient?.(e.clientX, e.clientY)}
      onpointerleave={(e) => p.liveCanvasHost?.notifyHoverLeave?.(e.relatedTarget)}
      class="relative h-full w-full overflow-hidden rounded-[inherit] bg-transparent transition-opacity duration-75 {surfaceInteractive
        ? 'pointer-events-auto'
        : 'pointer-events-none'} {isReady ? 'opacity-100' : 'opacity-0'}"
    >
      <iframe
        bind:this={domIframeEl}
        data-widget-sandbox={p.widget.node_id}
        title={p.widget.title ?? p.widget.bundle_id}
        sandbox="allow-scripts"
        referrerpolicy="no-referrer"
        onload={handleIframeLoad}
        class="block h-full w-full border-0 bg-transparent"
      ></iframe>
    </div>
  {/if}
</div>

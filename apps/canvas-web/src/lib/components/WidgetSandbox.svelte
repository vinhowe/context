<script lang="ts">
  import { Icon } from "@context/ui";
  import { onDestroy, untrack } from "svelte";
  import type { LiveHtmlInCanvasHost, WidgetDragHandlers } from "#lib/canvas-widget-bindings";
  import {
    attachLiveDrawableActivityListeners,
    attachLiveIframeRepaintObservers,
    createLiveDrawableHost,
    type LiveDrawableHost,
    syncLiveDrawableGeometry,
  } from "#lib/gpu/html-in-canvas-live";
  import type { DrawableActivityTier } from "#lib/gpu/live-drawable-scheduler";
  import { computeLiveDrawableSlice, type LiveDrawableSlice } from "#lib/gpu/live-drawable-slice";
  import { parseWidgetPostMessage, type VisibleWidget, type WidgetPostMessage } from "#lib/wasm/widget-types";
  import { parseWidgetWheelMessage, unscaleWidgetWheelDeltas, type WidgetWheelPayload } from "#lib/widget-live-budget";
  import { buildWidgetSrcdoc, createWidgetWatchdog, parseWidgetStateJson } from "#lib/widget-session";

  interface Props {
    widget: VisibleWidget;
    nonce: number;
    interactive: boolean;
    cameraMoving?: boolean | undefined;
    yielded?: boolean | undefined;
    liveInCanvas?: boolean | undefined;
    liveCanvasHost?: LiveHtmlInCanvasHost | undefined;
    dragHandlers?: WidgetDragHandlers | undefined;
    onWheel?: ((widget: VisibleWidget, wheel: WidgetWheelPayload) => void) | undefined;
    onMessage: (nodeId: string, raw: unknown) => boolean;
    onTimeout: (nodeId: string) => void;
  }

  const p: Props = $props();

  let domIframeEl: HTMLIFrameElement | undefined = $state();
  let liveHostPair: LiveDrawableHost | undefined = $state();
  const widgetId = $derived(p.widget.node_id);
  const iframeEl = $derived(p.liveInCanvas ? liveHostPair?.iframe : domIframeEl);
  let isReady = $state(false);
  let pointerActive = $state(false);
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  let readyRaf: number | null = null;
  let stopRepaintObs: (() => void) | null = null;
  let dragging = $state(false);
  let dragOrigin: { pointerId: number; clientX: number; clientY: number; sx: number; sy: number } | null = null;
  let loadedKey = "";
  let currentNodeId = "";
  let loadedStateJson = "";
  let lastKnownStateJson = "";
  let pendingSrcdoc: string | null = null;
  let hostLoadSeq = 0;
  let activeSlice: LiveDrawableSlice | null = null;
  let viewportSize = $state({ w: 1, h: 1 });
  const useSandboxHostUrl = typeof window !== "undefined" && window.location.protocol === "app:";

  function onGripDown(e: PointerEvent): void {
    if (e.button !== 0 || !p.dragHandlers) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture failures.
    }
    const sx = p.widget.screen_x + p.widget.screen_width * 0.5;
    const sy = p.widget.screen_y + Math.min(16, p.widget.screen_height * 0.5);
    dragOrigin = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY, sx, sy };
    dragging = true;
    p.dragHandlers.onDragStart(sx, sy, e);
  }

  function onGripMove(e: PointerEvent): void {
    if (dragOrigin?.pointerId !== e.pointerId || !p.dragHandlers) return;
    e.stopPropagation();
    p.dragHandlers.onDragMove(
      dragOrigin.sx + (e.clientX - dragOrigin.clientX),
      dragOrigin.sy + (e.clientY - dragOrigin.clientY),
      e,
    );
  }

  function onGripUp(e: PointerEvent): void {
    if (dragOrigin?.pointerId !== e.pointerId || !p.dragHandlers) return;
    e.stopPropagation();
    const o = dragOrigin;
    dragOrigin = null;
    dragging = false;
    p.dragHandlers.onDragEnd(o.sx + (e.clientX - o.clientX), o.sy + (e.clientY - o.clientY), e);
  }

  function onGripCancel(): void {
    if (!dragOrigin) return;
    dragOrigin = null;
    dragging = false;
    p.dragHandlers?.onDragCancel();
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
      stopRepaintObs = attachLiveIframeRepaintObservers(el, () => host.notifyRepaint(id));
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

  // invariant-ignore: no-unreasoned-effect -- mounts imperative `<div drawable><iframe>` host inside `<canvas content="drawable">` and registers it with WebGPU HtmlInCanvasPool
  $effect(() => {
    const host = p.liveInCanvas ? p.liveCanvasHost : undefined;
    const id = widgetId;
    const canvas = host?.getCanvasEl();
    if (!host || !canvas) {
      liveHostPair = undefined;
      return;
    }
    const pair = createLiveDrawableHost(
      id,
      untrack(() => p.widget.title ?? p.widget.bundle_id),
    );
    canvas.appendChild(pair.hostEl);
    host.registerElement(id, pair.hostEl, { waitForReady: true });
    loadedKey = "";
    activeSlice = null;
    const stopResize = observeCanvasSize(canvas, (w, h) => {
      if (w !== viewportSize.w || h !== viewportSize.h) viewportSize = { w, h };
    });
    const stopActivity = attachLiveDrawableActivityListeners(pair.hostEl, (active) => {
      pointerActive = active;
    });
    liveHostPair = pair;
    return () => {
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
  });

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
      interactive: p.interactive && isReady,
      slice: nextSlice,
      skipGeometrySync: Boolean(p.yielded ?? p.cameraMoving),
    });
    if (rasterChanged) host.notifySliceChanged(widgetId, nextSlice.uvRect);
  });

  const activityTier = $derived<DrawableActivityTier>(
    p.widget.is_interacting || p.widget.is_selected || pointerActive ? "active" : "background",
  );

  // invariant-ignore: no-unreasoned-effect -- updates per-widget active/background scheduling tier in WebGPU HtmlInCanvasPool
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
    clearReadyTimer();
    isReady = false;
    if (p.liveInCanvas) p.liveCanvasHost?.setElementReady?.(p.widget.node_id, false);
    currentNodeId = p.widget.node_id;
    loadedStateJson = p.widget.state_json;
    lastKnownStateJson = p.widget.state_json;
    const docHtml = untrack(() =>
      buildWidgetSrcdoc({
        html: p.widget.html ?? "",
        stateJson: p.widget.state_json,
        widgetId: p.widget.node_id,
        title: p.widget.title ?? p.widget.bundle_id,
        isDark: detectDarkTheme(),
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

  // invariant-ignore: no-unreasoned-effect -- loads HTML into the external iframe DOM (`src`/`srcdoc`) and pushes state updates via `postMessage`
  $effect(() => {
    const el = iframeEl;
    const key = `${p.widget.node_id}:${p.nonce}:${p.widget.html ?? ""}`;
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

  function handleWindowMessage(event: MessageEvent<unknown>): void {
    const target = matchWidgetWindow(event);
    if (!target) return;
    if (useSandboxHostUrl && isHostReadyPayload(event.data)) {
      flushPendingSrcdoc(target.win);
      return;
    }
    const wheel = parseWidgetWheelMessage(event.data);
    if (wheel !== null) {
      const cssZoom = p.liveInCanvas ? (activeSlice?.rasterScale ?? 1) : 1;
      p.onWheel?.(p.widget, unscaleWidgetWheelDeltas(wheel, cssZoom));
      return;
    }
    syncMessageState(target.el, parseWidgetPostMessage(event.data));
    p.onMessage(p.widget.node_id, event.data);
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
  const worldZoom = $derived(Math.max(0.01, p.widget.zoom));
  const worldWidth = $derived(Math.max(1, Math.round(p.widget.screen_width / worldZoom)));
  const worldHeight = $derived(Math.max(1, Math.round(p.widget.screen_height / worldZoom)));
</script>

<svelte:window onmessage={handleWindowMessage} />

<div class="group relative h-full w-full rounded-[inherit] pointer-events-none">
  {#if p.interactive && isReady}
    <div
      role="button"
      tabindex="-1"
      aria-label="Move {p.widget.title ?? p.widget.bundle_id}"
      data-widget-grip={p.widget.node_id}
      onpointerdown={onGripDown}
      onpointermove={onGripMove}
      onpointerup={onGripUp}
      onpointercancel={onGripCancel}
      class="pointer-events-auto absolute -top-6 left-0 inline-flex h-5 max-w-full items-center gap-1 rounded-md border border-border/80 bg-surface/90 px-1.5 text-2xs font-medium text-muted-foreground shadow-xs backdrop-blur-xs transition-opacity {dragging
        ? 'cursor-grabbing opacity-100 text-foreground'
        : p.widget.is_selected
          ? 'cursor-grab opacity-95 hover:text-foreground'
          : 'cursor-grab opacity-45 hover:opacity-100 hover:text-foreground'}"
    >
      <Icon name="grip-horizontal" class="size-3 shrink-0" />
      <span class="truncate">{p.widget.title ?? p.widget.bundle_id}</span>
    </div>
  {/if}

  {#if !p.liveInCanvas}
    <div
      class="relative h-full w-full overflow-hidden rounded-[inherit] bg-transparent transition-opacity duration-75 {p.interactive &&
      isReady
        ? 'pointer-events-auto'
        : 'pointer-events-none'} {isReady ? 'opacity-100' : 'opacity-0'}"
    >
      <iframe
        bind:this={domIframeEl}
        data-widget-sandbox={p.widget.node_id}
        title={p.widget.title ?? p.widget.bundle_id}
        sandbox="allow-scripts"
        referrerpolicy="no-referrer"
        class="block origin-top-left border-0 bg-transparent"
        style:width="{worldWidth}px"
        style:height="{worldHeight}px"
        style:transform="scale({worldZoom})"
      ></iframe>
    </div>
  {/if}
</div>

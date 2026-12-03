<script lang="ts">
  import { Copy } from "@context/dev-review";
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
  let manuallyPaused = $state(false);
  let wasInteracting = false;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  let readyRaf: number | null = null;
  let stopRepaintObs: (() => void) | null = null;
  let dragging = $state(false);
  let loadedKey = "";
  let currentNodeId = "";
  let loadedStateJson = "";
  let lastKnownStateJson = "";
  let pendingSrcdoc: string | null = null;
  let hostLoadSeq = 0;
  let activeSlice: LiveDrawableSlice | null = null;
  let viewportSize = $state({ w: 1, h: 1 });
  const useSandboxHostUrl = typeof window !== "undefined" && window.location.protocol === "app:";

  function toggleManualPause(e?: Event): void {
    e?.stopPropagation();
    manuallyPaused = !manuallyPaused;
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
  }

  function handleWindowKeyDown(e: KeyboardEvent): void {
    if (!p.liveInCanvas || !isReady || !p.widget.is_selected) return;
    if (e.altKey || e.metaKey || e.ctrlKey || !e.shiftKey || e.code !== "KeyP") return;
    if (isEditableTarget(e.target)) return;
    e.preventDefault();
    manuallyPaused = !manuallyPaused;
  }

  function onGripDown(e: PointerEvent): void {
    if (e.button !== 0 || !p.dragHandlers) return;
    e.stopPropagation();
    e.preventDefault();
    const sx = p.widget.screen_x + p.widget.screen_width * 0.5;
    const sy = p.widget.screen_y + Math.min(16, p.widget.screen_height * 0.5);
    p.dragHandlers.beginGripDrag(sx, sy, e, (active) => {
      dragging = active;
    });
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
    const stopActivity = attachLiveDrawableActivityListeners(
      pair.hostEl,
      (active) => {
        pointerActive = active;
      },
      () => {
        if (manuallyPaused) manuallyPaused = false;
        host.notifyInteracted(id);
      },
    );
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
      manuallyPaused = false;
      if (liveHostPair === pair) liveHostPair = undefined;
    };
  });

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

  const activityTier = $derived<DrawableActivityTier>(
    manuallyPaused && !p.widget.is_interacting
      ? "paused"
      : p.widget.is_interacting || pointerActive
        ? "active"
        : "background",
  );

  // invariant-ignore: no-unreasoned-effect -- syncs active/background/paused scheduling tier and auto-resumes when entering interaction mode
  $effect(() => {
    const interacting = p.widget.is_interacting;
    if (interacting && !wasInteracting && manuallyPaused) manuallyPaused = false;
    wasInteracting = interacting;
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

<svelte:window onmessage={handleWindowMessage} onkeydown={handleWindowKeyDown} />

<div
  data-widget-paused={manuallyPaused && p.liveInCanvas && isReady ? "true" : undefined}
  class="group relative h-full w-full rounded-[inherit] pointer-events-none {manuallyPaused && p.liveInCanvas && isReady
    ? 'border border-dashed border-foreground/35'
    : ''}"
>
  {#if isReady}
    {@const chromeInteractive = p.interactive || dragging}
    <div class="pointer-events-none absolute -top-6 left-0 inline-flex max-w-full items-center gap-1">
      <div
        role="button"
        tabindex="-1"
        aria-label="Move {p.widget.title ?? p.widget.bundle_id}"
        data-slot="badge"
        data-widget-grip={p.widget.node_id}
        onpointerdown={onGripDown}
        class="ui-trim {chromeInteractive
          ? 'pointer-events-auto'
          : 'pointer-events-none'} inline-flex h-5 max-w-full items-center gap-1 rounded-md border border-border/80 bg-surface/90 [--btn-px:0.4375rem] [--btn-icon-px:0.25rem] text-2xs font-medium text-muted-foreground shadow-xs backdrop-blur-xs transition-opacity {dragging
          ? 'cursor-grabbing opacity-100 text-foreground'
          : p.widget.is_selected || manuallyPaused
            ? 'cursor-grab opacity-95 hover:text-foreground'
            : 'cursor-grab opacity-45 hover:opacity-100 hover:text-foreground'}"
      >
        <Icon name="grip-horizontal" class="size-3 shrink-0" />
        <span class="truncate">{p.widget.title ?? p.widget.bundle_id}</span>
      </div>
      {#if p.liveInCanvas}
        <button
          type="button"
          data-slot="badge"
          data-widget-pause={p.widget.node_id}
          aria-pressed={manuallyPaused}
          aria-label={manuallyPaused
            ? `Resume ${p.widget.title ?? p.widget.bundle_id}`
            : `Pause ${p.widget.title ?? p.widget.bundle_id}`}
          onpointerdown={(e) => e.stopPropagation()}
          onclick={toggleManualPause}
          class="ui-trim {chromeInteractive
            ? 'pointer-events-auto'
            : 'pointer-events-none'} inline-flex h-5 shrink-0 items-center gap-1 rounded-md border [--btn-px:0.4375rem] [--btn-icon-px:0.25rem] text-2xs font-medium shadow-xs backdrop-blur-xs transition-opacity {manuallyPaused
            ? 'border-foreground/30 bg-surface/95 text-foreground opacity-95 hover:bg-surface'
            : p.widget.is_selected || pointerActive
              ? 'border-border/80 bg-surface/90 text-muted-foreground opacity-90 hover:text-foreground'
              : 'border-border/80 bg-surface/90 text-muted-foreground opacity-45 hover:opacity-100 hover:text-foreground'}"
        >
          <Icon name={manuallyPaused ? "play" : "pause"} class="size-3 shrink-0" />
          {#if manuallyPaused}
            <Copy id="widget.paused" />
          {/if}
        </button>
      {/if}
    </div>
  {/if}

  {#if !p.liveInCanvas}
    <div
      data-canvas-embed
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
        class="block origin-top-left border-0 bg-transparent"
        style:width="{worldWidth}px"
        style:height="{worldHeight}px"
        style:transform="scale({worldZoom})"
      ></iframe>
    </div>
  {/if}
</div>

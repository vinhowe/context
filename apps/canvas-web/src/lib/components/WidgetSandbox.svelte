<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Check } from "@lucide/svelte";
  import { onDestroy, untrack } from "svelte";
  import { parseWidgetPostMessage, type VisibleWidget, type WidgetPostMessage } from "#lib/wasm/widget-types";
  import { buildWidgetSrcdoc, createWidgetWatchdog, parseWidgetStateJson } from "#lib/widget-session";

  interface Props {
    widget: VisibleWidget;
    nonce: number;
    onMessage: (nodeId: string, raw: unknown) => boolean;
    onTimeout: (nodeId: string) => void;
    onDone: () => void;
  }

  const p: Props = $props();

  let iframeEl: HTMLIFrameElement | undefined = $state();
  let isReady = $state(false);
  let loadedKey = "";
  let currentNodeId = "";
  let loadedStateJson = "";
  let lastKnownStateJson = "";
  let pendingSrcdoc: string | null = null;
  let hostLoadSeq = 0;
  const useSandboxHostUrl = typeof window !== "undefined" && window.location.protocol === "app:";

  const watchdog = createWidgetWatchdog(2500, () => {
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

  function syncMessageState(el: HTMLIFrameElement, msg: WidgetPostMessage | null): void {
    if (msg === null) {
      watchdog.disarm();
      return;
    }
    if (msg.type === "ready" || msg.type === "error") {
      watchdog.disarm();
      if (msg.type === "ready") isReady = true;
    }
    if (msg.type === "widgetState") {
      lastKnownStateJson = msg.stateJson;
      loadedStateJson = msg.stateJson;
    } else if (msg.type === "ready" && lastKnownStateJson !== loadedStateJson) {
      loadedStateJson = lastKnownStateJson;
      pushExternalState(el, lastKnownStateJson);
    }
  }

  $effect(() => {
    const el = iframeEl;
    const key = `${p.widget.node_id}:${p.nonce}:${p.widget.html ?? ""}`;
    if (!el) return;
    if (key !== loadedKey) {
      loadedKey = key;
      isReady = false;
      currentNodeId = p.widget.node_id;
      loadedStateJson = p.widget.state_json;
      lastKnownStateJson = p.widget.state_json;
      const isDark =
        typeof document !== "undefined" &&
        (document.documentElement.classList.contains("dark") ||
          window.matchMedia?.("(prefers-color-scheme: dark)").matches);
      const docHtml = untrack(() =>
        buildWidgetSrcdoc({
          html: p.widget.html ?? "",
          stateJson: p.widget.state_json,
          widgetId: p.widget.node_id,
          title: p.widget.title ?? p.widget.bundle_id,
          isDark,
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

  function handleWindowMessage(event: MessageEvent<unknown>): void {
    const el = iframeEl;
    const win = el?.contentWindow;
    if (!el || !win || event.source !== win || event.origin !== "null") return;
    if (useSandboxHostUrl && isHostReadyPayload(event.data)) {
      if (pendingSrcdoc !== null) {
        const html = pendingSrcdoc;
        pendingSrcdoc = null;
        win.postMessage({ type: "renderWidgetSrcdoc", html }, "*");
      }
      return;
    }
    syncMessageState(el, parseWidgetPostMessage(event.data));
    p.onMessage(p.widget.node_id, event.data);
  }

  onDestroy(() => {
    watchdog.disarm();
    currentNodeId = "";
    pendingSrcdoc = null;
    if (iframeEl) {
      if (useSandboxHostUrl) iframeEl.src = "about:blank";
      else iframeEl.srcdoc = "";
    }
  });
  const worldZoom = $derived(Math.max(0.01, p.widget.zoom));
  const worldWidth = $derived(Math.max(1, p.widget.screen_width / worldZoom));
  const worldHeight = $derived(Math.max(1, p.widget.screen_height / worldZoom));
</script>

<svelte:window onmessage={handleWindowMessage} />

<div
  class="pointer-events-auto relative h-full w-full overflow-hidden rounded-[inherit] transition-opacity duration-75 {isReady
    ? 'border border-foreground/45 bg-surface opacity-100 shadow-md'
    : 'bg-transparent opacity-0'}"
>
  <iframe
    bind:this={iframeEl}
    data-widget-sandbox={p.widget.node_id}
    title={p.widget.title ?? p.widget.bundle_id}
    sandbox="allow-scripts"
    referrerpolicy="no-referrer"
    class="block origin-top-left border-0 bg-surface"
    style:width="{worldWidth}px"
    style:height="{worldHeight}px"
    style:transform="scale({worldZoom})"
  ></iframe>

  <button
    type="button"
    data-widget-done
    onclick={() => p.onDone()}
    class="absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-1 rounded-[6px] border border-border bg-surface/95 px-2 py-0.5 text-[11px] font-medium text-foreground shadow-xs hover:bg-accent"
  >
    <Check class="size-3" />
    <Copy id="widget.done" />
  </button>
</div>

<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Check } from "@lucide/svelte";
  import { onDestroy, untrack } from "svelte";
  import { parseWidgetPostMessage, type VisibleWidget } from "#lib/wasm/widget-types";
  import { buildWidgetSrcdoc, createWidgetWatchdog } from "#lib/widget-session";

  interface Props {
    widget: VisibleWidget;
    nonce: number;
    onMessage: (nodeId: string, raw: unknown) => boolean;
    onTimeout: (nodeId: string) => void;
    onDone: () => void;
  }

  const p: Props = $props();

  let iframeEl: HTMLIFrameElement | undefined = $state();
  let loadedKey = "";
  let currentNodeId = "";

  const watchdog = createWidgetWatchdog(2500, () => {
    if (currentNodeId.length > 0) {
      p.onTimeout(currentNodeId);
    }
  });

  $effect(() => {
    const el = iframeEl;
    const key = `${p.widget.node_id}:${p.nonce}:${p.widget.html ?? ""}`;
    if (!el || key === loadedKey) return;
    loadedKey = key;
    currentNodeId = p.widget.node_id;
    el.srcdoc = untrack(() =>
      buildWidgetSrcdoc({
        html: p.widget.html ?? "",
        stateJson: p.widget.state_json,
        widgetId: p.widget.node_id,
        title: p.widget.title ?? p.widget.bundle_id,
      }),
    );
    watchdog.arm();
  });

  function handleWindowMessage(event: MessageEvent<unknown>): void {
    const win = iframeEl?.contentWindow;
    if (!win || event.source !== win || event.origin !== "null") return;
    const msg = parseWidgetPostMessage(event.data);
    if (msg === null || msg.type === "ready" || msg.type === "error") {
      watchdog.disarm();
    }
    p.onMessage(p.widget.node_id, event.data);
  }

  onDestroy(() => {
    watchdog.disarm();
    currentNodeId = "";
    if (iframeEl) {
      iframeEl.srcdoc = "";
    }
  });
</script>

<svelte:window onmessage={handleWindowMessage} />

<div
  class="pointer-events-auto relative h-full w-full overflow-hidden rounded-[inherit] border border-foreground/45 bg-surface shadow-md"
>
  <iframe
    bind:this={iframeEl}
    data-widget-sandbox={p.widget.node_id}
    title={p.widget.title ?? p.widget.bundle_id}
    sandbox="allow-scripts"
    referrerpolicy="no-referrer"
    class="block h-full w-full border-0 bg-surface"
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

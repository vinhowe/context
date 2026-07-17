<script lang="ts">
  import { onMount } from "svelte";

  // The overlay is the reference monitor: the widget runs in a sandboxed iframe (opaque origin,
  // no allow-same-origin) and can only talk over postMessage. Rows come from the widget's note
  // via the server's lens; put_row goes back through the server's lens `put` (surface-law 1:
  // every write passes through a put lens; the server is the single vault writer).
  let { app = "time-block", serverUrl = "http://127.0.0.1:4477" }: { app?: string; serverUrl?: string } =
    $props();

  let iframe: HTMLIFrameElement | undefined = $state();
  let rows = $state<Record<string, unknown>[]>([]);

  function push() {
    iframe?.contentWindow?.postMessage({ type: "rows", rows: $state.snapshot(rows) }, "*");
  }

  async function load() {
    const r = await window.noteAgent.widgetGet(app);
    rows = (r?.rows as Record<string, unknown>[]) ?? [];
    push();
  }

  async function onMessage(e: MessageEvent) {
    if (!iframe || e.source !== iframe.contentWindow) return; // only our widget frame
    const m = e.data ?? {};
    if (m.type === "ready") {
      push(); // serve whatever we have; load() also pushes when it returns
    } else if (m.type === "put_row") {
      const r = await window.noteAgent.widgetPut(app, m.row);
      rows = (r?.rows as Record<string, unknown>[]) ?? rows;
      push();
    }
  }

  onMount(() => {
    window.addEventListener("message", onMessage);
    void load();
    return () => window.removeEventListener("message", onMessage);
  });
</script>

<iframe
  bind:this={iframe}
  sandbox="allow-scripts"
  src={`${serverUrl}/apps/${app}/index.html`}
  title={app}
  class="h-[420px] w-full border-0 bg-transparent [-webkit-app-region:no-drag]"
></iframe>

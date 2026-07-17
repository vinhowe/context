<script lang="ts">
  import { onMount } from "svelte";

  // The overlay is the reference monitor: the widget runs in a sandboxed iframe (opaque origin,
  // no allow-same-origin) and can only talk over postMessage. We push `rows` down and apply the
  // effects it sends up. Rows are a local stub for now; the lens data source + server writes
  // wire in later without changing this contract.
  let { app = "hello", serverUrl = "http://127.0.0.1:4477" }: { app?: string; serverUrl?: string } = $props();

  let iframe: HTMLIFrameElement | undefined = $state();
  let rows = $state<Record<string, unknown>[]>([
    { id: 1, label: "alpha" },
    { id: 2, label: "beta" },
  ]);

  function push() {
    iframe?.contentWindow?.postMessage({ type: "rows", rows: $state.snapshot(rows) }, "*");
  }

  function onMessage(e: MessageEvent) {
    if (!iframe || e.source !== iframe.contentWindow) return; // only our widget frame
    const m = e.data ?? {};
    if (m.type === "ready") {
      push();
    } else if (m.type === "put_row") {
      rows = rows.map((r) => (r.id === m.row?.id ? m.row : r));
      push();
    }
    // open_note / notify would forward to the server here (deferred).
  }

  onMount(() => {
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  });
</script>

<div class="p-2">
  <div class="mb-1 flex items-center gap-2 text-[11px] uppercase tracking-wide text-neutral-500">
    <span class="h-1.5 w-1.5 rounded-full bg-violet-400/90"></span>
    widget · {app}
  </div>
  <iframe
    bind:this={iframe}
    sandbox="allow-scripts"
    src={`${serverUrl}/apps/${app}/index.html`}
    title={app}
    class="h-[280px] w-full rounded-md border border-white/10 bg-transparent [-webkit-app-region:no-drag]"
  ></iframe>
</div>

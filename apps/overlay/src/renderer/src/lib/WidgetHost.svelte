<script lang="ts">
  import { onMount } from "svelte";

  // The overlay is the reference monitor: the widget runs in a sandboxed iframe (opaque origin,
  // no allow-same-origin) and can only talk over postMessage. Rows come from the widget's note
  // via the server's lens; put_row goes back through the server's lens `put` (surface-law 1:
  // every write passes through a put lens; the server is the single vault writer).
  //
  // Liveness (surface-law 4) is handled HERE, transparently — widgets stay pure views:
  // - note.changed events matching our note trigger a re-get (echoes deduped by sha)
  // - refreshes are held while the SDK reports a pointer gesture in flight
  // - puts carry {sha, row} the surface last saw; the server refuses same-row conflicts
  //   (hand edits win) and the dropped click is explained by the edge pulse + new truth
  const { app = "time-block", serverUrl = "http://127.0.0.1:4477" }: { app?: string; serverUrl?: string } =
    $props();

  /** What a widget frame posts up (packages/widget-sdk). Untrusted: every field is checked. */
  interface WidgetMessage { type?: unknown; active?: unknown; row?: unknown }
  const idOf = (row: unknown): unknown =>
    typeof row === "object" && row !== null ? (row as { id?: unknown }).id : undefined;

  let iframe: HTMLIFrameElement | undefined = $state();
  let rows = $state<Record<string, unknown>[]>([]);
  let sha = $state<string | null>(null);
  let notePath = $state<string | null>(null);
  let pulse = $state(false); // edge flash: "the substrate moved under you"
  let gestureActive = false;
  let refreshQueued = false;

  function push() {
    iframe?.contentWindow?.postMessage({ type: "rows", rows: $state.snapshot(rows) }, "*");
  }

  function flash() {
    pulse = true;
    setTimeout(() => (pulse = false), 700);
  }

  function apply(r: { rows?: unknown[]; sha?: string; path?: string } | null, foreign: boolean) {
    if (!r?.rows) return;
    const next = r.rows as Record<string, unknown>[];
    const changed = JSON.stringify(next) !== JSON.stringify($state.snapshot(rows));
    rows = next;
    if (r.sha) sha = r.sha;
    if (r.path) notePath = r.path;
    push();
    if (foreign && changed) flash();
  }

  async function load() {
    apply(await window.noteAgent.widgetGet(app), false);
  }

  async function refresh() {
    if (gestureActive) {
      refreshQueued = true; // rows never change under a press; deliver after pointerup
      return;
    }
    apply(await window.noteAgent.widgetGet(app), true);
  }

  function onMessage(e: MessageEvent<WidgetMessage | null | undefined>) {
    if (e.source !== iframe?.contentWindow) return; // only our widget frame
    const m: WidgetMessage = e.data ?? {};
    if (m.type === "ready") {
      push(); // serve whatever we have; load() also pushes when it returns
    } else if (m.type === "gesture") {
      gestureActive = !!m.active;
      if (!gestureActive && refreshQueued) {
        refreshQueued = false;
        void refresh();
      }
    } else if (m.type === "put_row") {
      void putRow(m.row);
    }
  }

  async function putRow(row: unknown) {
    // Attach what this surface last saw: note version + that row's prior state.
    const baseRow = rows.find((r) => r.id === idOf(row)) ?? null;
    const r = await window.noteAgent.widgetPut(app, row, {
      sha: sha ?? "",
      row: $state.snapshot(baseRow),
    });
    // conflict: the same row moved under us — the click was dropped; show truth + pulse.
    apply(r, !!r.conflict);
  }

  onMount(() => {
    window.addEventListener("message", onMessage);
    void load();
    // Live refresh: our note changed on disk (hand edit / sync / a run's write).
    window.noteAgent.onServerMessage((msg) => {
      if (msg.type !== "note.changed") return;
      if (!notePath || msg.path !== notePath) return;
      if (msg.sha === sha) return; // echo of our own write — already current
      void refresh();
    });
    return () => window.removeEventListener("message", onMessage);
  });
</script>

<div
  class="rounded-lg transition-shadow duration-300 {pulse
    ? 'ring-2 ring-amber-300/70'
    : 'ring-0 ring-transparent'}"
>
  <iframe
    bind:this={iframe}
    sandbox="allow-scripts"
    src={`${serverUrl}/apps/${app}/index.html`}
    title={app}
    class="h-[420px] w-full border-0 bg-transparent no-drag"
  ></iframe>
</div>

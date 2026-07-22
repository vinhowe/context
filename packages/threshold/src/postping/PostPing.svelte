<script>
  // The post ping: one tap, never nagged. Ignoring it (45s) or closing the window still
  // closes the episode server-side — just without a post value (missing data, not a sin).
  const gateId = new URLSearchParams(location.search).get("gate") ?? "";
  let sent = false;

  async function tap(post) {
    sent = true;
    await chrome.runtime.sendMessage({ type: "gate.close", gate: gateId, post }).catch(() => null);
    window.close();
  }

  function closeWithout() {
    if (sent) return;
    sent = true;
    // fire-and-forget; the window may be tearing down
    chrome.runtime.sendMessage({ type: "gate.close", gate: gateId }).catch(() => null);
  }

  setTimeout(() => {
    closeWithout();
    window.close();
  }, 45_000);

  window.addEventListener("beforeunload", closeWithout);
</script>

<div class="flex h-screen flex-col justify-center bg-zinc-900 px-6">
  <p class="text-lg font-medium">Now?</p>
  <p class="mt-1 text-xs text-zinc-500">1 rough — 5 good</p>
  <div class="mt-4 flex gap-2">
    {#each [1, 2, 3, 4, 5] as n}
      <button
        class="flex-1 rounded-lg bg-zinc-800 py-3 text-lg hover:bg-zinc-700"
        onclick={() => tap(n)}
      >
        {n}
      </button>
    {/each}
  </div>
</div>

<script>
  // The gate: warrant tap → state tap → (maybe) the form's message. Two taps, four
  // seconds. If the server is unreachable the gate never traps you — degrade open.
  const gateId = new URLSearchParams(location.search).get("gate") ?? "";

  let cfg = $state(null); // {label, form, warrants, stats, substitute}
  let phase = $state("loading"); // loading | hold | warrant | other | pre | message
  let warrant = $state("");
  let otherText = $state("");
  let hold = $state(5);
  let message = $state("");
  let substituteFirst = $state(false);

  function send(msg) {
    return chrome.runtime.sendMessage(msg).catch(() => null);
  }

  function done() {
    window.parent.postMessage({ type: "threshold.done" }, "*");
  }

  $effect(() => {
    void init();
  });

  async function init() {
    cfg = await send({ type: "gate.ui.init", gate: gateId });
    if (!cfg) return done();
    if (cfg.form === "hold-5s") {
      phase = "hold";
      const t = setInterval(() => {
        hold -= 1;
        if (hold <= 0) {
          clearInterval(t);
          phase = "warrant";
        }
      }, 1000);
    } else {
      phase = "warrant";
    }
  }

  function pick(w) {
    warrant = w;
    phase = "pre";
  }

  // The menu is a convenience, not a schema: the server files any warrant string.
  // Empty free-text lands in `unsorted` — an honest "I don't know why" is data too.
  function pickOther() {
    warrant = otherText.trim() || "unsorted";
    phase = "pre";
  }

  async function tapPre(n) {
    const r = await send({ type: "gate.open", gate: gateId, warrant, pre: n });
    if (r?.message) {
      message = r.message;
      substituteFirst = r.form === "substitute-first";
      phase = "message";
      if (!substituteFirst) setTimeout(done, 2600);
    } else {
      done();
    }
  }

  function statLine(w) {
    const s = cfg?.stats?.[w];
    if (!s || !s.n) return "";
    const d = s.meanDelta > 0 ? `+${s.meanDelta}` : `${s.meanDelta}`;
    return `Δ${d} · ${s.n}×`;
  }
</script>

<div class="fixed inset-0 flex items-center justify-center bg-black/70 backdrop-blur-sm">
  <div class="w-105 max-w-[92vw] rounded-2xl border border-white/10 bg-zinc-900/95 p-6 shadow-2xl">
    {#if phase === "loading"}
      <p class="text-sm text-zinc-500">…</p>
    {:else if phase === "hold"}
      <p class="text-lg font-medium">{cfg.label}</p>
      <p class="mt-2 text-sm text-zinc-400">hold — {hold}</p>
    {:else if phase === "warrant"}
      <p class="text-lg font-medium">{cfg.label} — why?</p>
      <div class="mt-4 flex flex-col gap-2">
        {#each cfg.warrants as w}
          <button
            class="flex items-baseline justify-between rounded-lg bg-zinc-800 px-4 py-2.5 text-left text-sm hover:bg-zinc-700"
            onclick={() => pick(w)}
          >
            <span>{w}</span>
            {#if cfg.form === "delta-history"}
              <span class="text-xs text-zinc-400">{statLine(w)}</span>
            {/if}
          </button>
        {/each}
        <button
          class="rounded-lg px-4 py-2 text-left text-sm text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300"
          onclick={() => (phase = "other")}
        >
          none of these…
        </button>
      </div>
    {:else if phase === "other"}
      <p class="text-lg font-medium">What for?</p>
      <p class="mt-1 text-xs text-zinc-500">optional — blank files as “unsorted”</p>
      <!-- svelte-ignore a11y_autofocus -->
      <input
        class="mt-4 w-full rounded-lg border border-white/10 bg-zinc-800 px-4 py-2.5 text-sm outline-none placeholder:text-zinc-600 focus:border-white/25"
        placeholder="the actual reason"
        autofocus
        bind:value={otherText}
        onkeydown={(e) => e.key === "Enter" && pickOther()}
      />
      <button
        class="mt-3 w-full rounded-lg bg-zinc-800 py-2.5 text-sm hover:bg-zinc-700"
        onclick={pickOther}
      >
        log it
      </button>
    {:else if phase === "pre"}
      <p class="text-lg font-medium">Right now?</p>
      <p class="mt-1 text-xs text-zinc-500">1 rough — 5 good</p>
      <div class="mt-4 flex gap-2">
        {#each [1, 2, 3, 4, 5] as n}
          <button
            class="flex-1 rounded-lg bg-zinc-800 py-3 text-lg hover:bg-zinc-700"
            onclick={() => tapPre(n)}
          >
            {n}
          </button>
        {/each}
      </div>
    {:else if phase === "message"}
      <p class="text-sm leading-relaxed text-zinc-200">{message}</p>
      {#if substituteFirst}
        <div class="mt-5 flex gap-2">
          <button
            class="flex-1 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-medium hover:bg-emerald-600"
            onclick={() => send({ type: "gate.leave", gate: gateId })}
          >
            Do that instead
          </button>
          <button
            class="rounded-lg bg-zinc-800 px-4 py-2.5 text-sm text-zinc-400 hover:bg-zinc-700"
            onclick={done}
          >
            Continue
          </button>
        </div>
      {/if}
    {/if}
  </div>
</div>

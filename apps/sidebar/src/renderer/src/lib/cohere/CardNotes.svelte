<script lang="ts">
  // Under a card on the table (CohereSpread.svelte): when it'll be asked about, and how it's gone,
  // its reports the latest day first (report.ts in shared). `mode`, from the table's keys: "report",
  // a line for today's words (↵ keeps them, emptied takes them away); "later", the times to be
  // asked, by number (0: not at all). Esc, or done, puts either away.
  import Bell from "@lucide/svelte/icons/bell";
  import type { Id } from "$shared/model";
  import { reportDrafts } from "$shared/report";
  import { store } from "../store.svelte";
  import { stamp, dayLabel } from "../time";
  import { track } from "../track";
  import { laterTimes, type Mode } from "./later";

  const {
    entry,
    day,
    mode,
    onmode,
    x,
    y,
    above,
  }: {
    entry: Id;
    day: string;
    mode: Mode;
    /** Done with it (or Esc): "none". */
    onmode: (m: Mode) => void;
    /** Where it goes: its middle across, and its top (or, `above`, its bottom), px. */
    x: number;
    y: number;
    above: boolean;
  } = $props();

  /** The most of its reports shown. */
  const SHOWN = 4;

  let words = $state("");
  const reports = $derived.by(() => {
    track(store.rev);
    return store.model.reports.of(entry).slice(0, SHOWN);
  });
  const reminder = $derived.by(() => {
    track(store.rev);
    return store.model.reports.reminder(entry);
  });
  const times = $derived(mode === "later" ? laterTimes(new Date()) : []);
  const asking = $derived(reminder !== undefined && Date.parse(reminder.at) <= Date.now());

  $effect(() => {
    if (mode === "report") words = store.model.reports.on(entry, day);
  });

  function keep(): void {
    void store.append(reportDrafts(store.model, entry, day, words.trim()));
    onmode("none");
  }

  function remindAt(at: Date | null): void {
    void store.append([{ type: "remind", data: { entry, at: at ? at.toISOString() : null } }]);
    onmode("none");
  }

  function laterKey(e: KeyboardEvent): void {
    if (mode !== "later") return;
    const t = times.find((l) => l.key === e.key);
    if (e.key === "Escape") onmode("none");
    else if (t) remindAt(t.at);
    else if (e.key === "0" && reminder) remindAt(null);
    else return;
    e.preventDefault();
  }

  const focusIn = (el: HTMLInputElement) => {
    el.focus();
  };
</script>

<svelte:window onkeydown={laterKey} />

{#if mode !== "none" || reports.length || reminder}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div
    class="notes"
    style:left="{x}px"
    style:top={above ? undefined : `${String(y)}px`}
    style:bottom={above ? `${String(window.innerHeight - y)}px` : undefined}
    onclick={(e) => {
      e.stopPropagation();
    }}
  >
    {#if mode === "later"}
      <p class="times">
        {#each times as t (t.key)}
          <button onclick={() => remindAt(t.at)}><kbd>{t.key}</kbd>{t.label}</button>
        {/each}
        {#if reminder}<button onclick={() => remindAt(null)}><kbd>0</kbd>not at all</button>{/if}
      </p>
    {:else if reminder}
      <p class="reminder" class:asking><Bell size={12} />{asking ? "asking" : stamp(reminder.at)}</p>
    {/if}
    {#if mode === "report"}
      <input
        use:focusIn
        bind:value={words}
        placeholder="How it went"
        onkeydown={(e) => {
          if (e.key === "Enter") keep();
          else if (e.key === "Escape") onmode("none");
          else return;
          e.preventDefault();
        }}
      />
    {/if}
    {#each reports as r (r.day)}
      {#if !(mode === "report" && r.day === day)}
        <p class="report"><span class="day">{dayLabel(`${r.day}T12:00`)}</span>{r.words}</p>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .notes {
    position: fixed;
    z-index: 60;
    width: 300px;
    translate: -50% 0;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgb(22 24 36 / 0.94);
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.5);
    color: rgb(222 224 240);
    font:
      400 13px/1.35 system-ui,
      sans-serif;
  }
  p {
    margin: 0;
  }
  .report + .report,
  .reminder + .report,
  input + .report {
    margin-top: 6px;
  }
  .day {
    margin-right: 8px;
    color: rgb(154 156 179);
    font-size: 11px;
  }
  .reminder {
    display: flex;
    align-items: center;
    gap: 5px;
    color: rgb(154 156 179);
    font-size: 12px;
  }
  .reminder.asking {
    color: rgb(240 200 120);
  }
  .times {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .times button {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border: 0;
    border-radius: 6px;
    background: rgb(255 255 255 / 0.08);
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  kbd {
    color: rgb(154 156 179);
    font: inherit;
    font-size: 11px;
  }
  input {
    width: 100%;
    padding: 4px 6px;
    border: 1px solid rgb(255 255 255 / 0.18);
    border-radius: 6px;
    background: rgb(0 0 0 / 0.25);
    color: inherit;
    font: inherit;
    outline: none;
  }
</style>

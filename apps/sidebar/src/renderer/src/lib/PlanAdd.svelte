<script lang="ts">
  // An add line, at the end of the month's and the week's aims and of the Plan on today and later
  // days (dayplan.ts places them): click it, or p, and write one after another. A line is free
  // text, an entry with the words as written, on the day, week or month (spanlines.ts). ↵ puts it there and
  // the line stays for the next; ↵ on an empty line, or Esc, gives the keyboard back. On Sunday
  // evening, while the week has no aims, its line asks for them (weekAsks: the phone pings).
  import { tick } from "svelte";
  import Bell from "@lucide/svelte/icons/bell";
  import Plus from "@lucide/svelte/icons/plus";
  import { weekAsks } from "$shared/weeks";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import type { Span } from "$shared/spans";
  import { addLine } from "./spanlines";
  import { focusRoot, ui } from "./ui.svelte";
  import { used } from "./usage";
  import Keys from "./Keys.svelte";

  const { span }: { span: Span } = $props();

  const asking = $derived.by(() => {
    track(store.rev);
    return span === "week" && weekAsks(store.model, new Date(ui.now));
  });
  let words = $state("");
  let input = $state<HTMLInputElement>();

  $effect(() => {
    if (ui.adding === span) input?.focus();
  });

  function done(): void {
    words = "";
    ui.adding = null;
    input?.blur();
    focusRoot();
  }

  async function add(): Promise<void> {
    const line = words.trim();
    if (!line) return done();
    words = "";
    used(span === "day" ? "plan.add" : span === "week" ? "week.aim" : "month.aim");
    await addLine(line, span);
    // (The row it adds can move this line in the page, and a moved input loses the keyboard: it
    // takes it back, for the next line.)
    ui.adding = span;
    await tick();
    input?.focus();
  }
</script>

<label class="flex min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-muted-foreground hover:text-foreground">
  {#if asking}<Bell class="size-3 shrink-0 text-amber-600 dark:text-amber-400" />{:else}<Plus
      class="size-3 shrink-0"
    />{/if}
  <input
    bind:this={input}
    bind:value={words}
    class="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70"
    placeholder={asking ? "What matters this week?" : `Add to the ${span}`}
    onfocus={() => (ui.adding = span)}
    onblur={() => {
      if (ui.adding === span) ui.adding = null;
    }}
    onkeydown={(e) => {
      if (e.key === "Enter") void add();
      else if (e.key === "Escape") done();
      else return;
      e.preventDefault();
      e.stopPropagation();
    }}
  />
  {#if span === "day" && ui.adding !== span}<Keys keys="p" class="h-3.5" />{/if}
</label>

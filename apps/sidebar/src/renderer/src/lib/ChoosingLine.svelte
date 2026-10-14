<script lang="ts">
  // Today's choosing line, after the Plan and Time to start (the user's Today, B): what C's finder
  // holds, in a line: "8 to plan (context app, cs452, episim), 2 need a start, 1 due soon, 1
  // unsorted". What's lately planned and up today counts as to plan, named by its first three, in
  // their first words (none: the threads most recently in). A click, or C, opens the finder.
  import ListTodo from "@lucide/svelte/icons/list-todo";
  import { titleOf } from "$shared/model";
  import { openPlanner } from "./pickers";
  import { plannable } from "./plannable";
  import { store } from "./store.svelte";
  import { firstWords } from "./threadname";
  import { track } from "./track";
  import { keyDay } from "./withkeys";
  import Keys from "./Keys.svelte";

  const said = $derived.by(() => {
    track(store.rev);
    const { entries, counts: c } = plannable(keyDay());
    const toPlan = c.up + c.lately;
    const from = c.start + c.soon + (toPlan ? 0 : c.unsorted);
    const names = entries.slice(from, from + 3).map((e) => firstWords(titleOf(e)));
    const n = (k: number, words: string): string => (k ? `${String(k)} ${words}` : "");
    return [
      `${toPlan ? String(toPlan) : "nothing"} to plan${names.length ? ` (${names.join(", ")})` : ""}`,
      n(c.start, c.start === 1 ? "needs a start" : "need a start"),
      n(c.soon, "due soon"),
      n(c.unsorted, "unsorted"),
    ]
      .filter(Boolean)
      .join(", ");
  });
</script>

<button
  class="flex w-full min-w-0 items-center gap-1 px-1.5 py-px text-left text-[0.625rem] text-muted-foreground/80 hover:text-foreground"
  title="Choose what to plan (C)"
  onclick={openPlanner}
  ><ListTodo class="size-3 shrink-0" /><span class="min-w-0 flex-1 truncate">{said}</span><Keys
    keys="C"
    class="h-3.5"
  /></button
>

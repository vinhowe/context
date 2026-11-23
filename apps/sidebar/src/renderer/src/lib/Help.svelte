<script lang="ts">
  // ? : every key, by group, with a search box that has the keyboard: type to keep only the rows
  // whose keys, words or group match (every word typed, fuzzily as the / filter does, or =word
  // exactly; case aside). Esc closes; so does ? while the box is empty, so ? ? still toggles. In a
  // pane of Context's side panel, only the keys that work there.
  import { hasWords, readWords } from "$shared/fuzzy";
  import { onMount } from "svelte";
  import { closeOverlay, ui } from "./ui.svelte";
  import { used } from "./usage";
  import Keys from "./Keys.svelte";
  import { claude, claudeFont } from "./claudecopy";

  const groups: [string, [string[], string][]][] = [
    [
      "Anywhere",
      [
        [["right ⌘⌘"], "the sidebar, from anywhere (o to write): right ⌘, tapped twice on its own"],
        [["⇧Esc"], "back to your app from anywhere"],
        [["⌥⇥"], "switch thread (hold, tap, release)"],
        [["⌥S"], "capture into current thread"],
        [["⌥P"], "dock to the side / float"],
        [["⌥⇧P", "H"], "hide / bring back (right ⌘⌘ also brings it back)"],
      ],
    ],
    [
      "Threads",
      [
        [["Space", ";"], "find / create thread"],
        [["⌃6"], "previous thread"],
        [["N"], "new thread inside this one"],
        [["S"], "split this entry off into a thread of its own, and go in"],
        [["V"], "a run of entries for S (j k stretch it, Esc lets go)"],
        [["-"], "back (again: further back)"],
        [["_"], claude("up to the thread you came from (or another it's in)")],
        [["F"], "put this thread in another (↵ toggles)"],
        [["T"], claude("focus tracking on / off (off for now)")],
        [["t"], claude("record: I'm in this thread now (off for now)")],
        [[":e name"], "go to or create"],
        [[":rename"], "rename"],
        [[":names"], claude("which threads' first lines are names")],
        [["x"], "in a thread, on an entry: cross it off (under “N closed” at the top); again: not"],
        [[":finish", ":letgo"], "finish for good / let go"],
      ],
    ],
    [
      "Today",
      [
        [["q"], "leave the thread, to Today: glance, the week and the day open"],
        [["[", "]"], "the day before / after"],
        [["c"], "commit to the day (45m 15:00 what done means)"],
        [["wd", "ww", "wm"], "move to the day, the week, the month (off where it was)"],
        [["C"], "make a line a to-do (x ticks it), or plain again"],
        [["r", "R"], "start the row (R: alongside); on a row under Done: keep it going"],
        [["x"], "a to-do: done that day / not done"],
        [["X", ":done"], "done, saying what happened (written in the thread)"],
        [["dd"], "in the day: off the plan, the week or the month, not that day, skip"],
        [[">"], "put off until a day (> fri waiting on Sam)"],
        [[":commit", ":defer"], "the same, typed"],
        [[":today"], "something onto the day's plan in one go (Breakfast 30m)"],
        [[":due"], "when it's due (fri, oct 20 5d), and so when it starts to ask; none: not due"],
        [["L", ":lead"], "how long before it's due you'd start (5d), whosever the date"],
        [["+", ":open"], "a thread for planning, or kept out of it (C won't suggest it)"],
        [["l", "↵"], "on “N quiet threads” (By area): open it like a fold"],
      ],
    ],
    [
      "Pins",
      [
        [["P", ":pin"], "pin in the thread it's shown under (at Today: overall), or renew (2w, oct 31, always)"],
        [[":unpin"], "unpin"],
        [["gp"], "to a pin in the strip at the top (again: the next)"],
        [["gd"], claude("to where the selected entry lives; already there, into it")],
        [["g'"], "every pin, due first, then overall, then by stance (↵ goes there)"],
        [["gt"], "the threads: Recent, By area, and what's in no thread"],
        [["gL"], "the day's log: everything written that day (again, or q: back to the Plan)"],
        [["gl"], "glance wide: the month, the week, today, tomorrow and the day after, side by side (again: back)"],
        [["↵"], "on a glance heading: into that thread on its own"],
        [["⌃w s"], "split the pane you're in: the same below it"],
        [["⌃w j", "⌃w k", "⌃j", "⌃k"], "into the pane below / above (wide: ⌃w h, ⌃w l; ⌃w w: round)"],
        [["⌃w p"], "back to the pane you were in last (⌃w t, ⌃w b: the first, the last)"],
        [["⌃w ⌃w"], "any ⌃w command works with ⌃ still held, as in vim"],
        [["⌃w c", "⌃w o"], "close the pane you're in / only the one you're in"],
        [["dd"], "on a pin in g': unpin"],
      ],
    ],
    [
      "Outline",
      [
        [["j", "k", "gg", "G"], "move"],
        [["⌃d", "⌃u"], "half page"],
        [["l", "h"], "open / fold a thread or a long entry"],
        [["za", "zR", "zM"], "toggle, open all, close all"],
        [["↵"], "go into thread / append to entry"],
      ],
    ],
    [
      "Filter",
      [
        [["/"], "this thread and everything inside it (at Today: everything), as one log"],
        [["g/"], "only this thread's own entries (at Today: those in no thread)"],
        [["'"], "everything emotionally relevant, #1-5 #pin (again: off)"],
        [['"'], "pins only, #pin (again: off)"],
        [["#2", "#<3", "#>=4", "#1-2"], "stance as filed; #pin: pinned there; any of them"],
        [["=word"], "words must all match, fuzzily; =word exactly"],
        [["↑", "↓"], "in /: past filters; empty ↵ clears"],
      ],
    ],
    [
      "Entries",
      [
        [["i", "a"], "edit in place (start / end)"],
        [["e"], "edit in normal mode"],
        [["o", "O"], "write a new entry; on the Plan, the week or the month: a new line under the row (O: above)"],
        [["b"], "edit thread notes (at Today: the day's, week's or month's)"],
        [["s"], "capture into this thread"],
        [["f"], claude("also file into… (Linked from: file here)")],
        [["m"], "move to another thread"],
        [["dd"], "remove from thread"],
        [["J", "K"], "move an entry down or up: the thread in your order (:bytime: as written)"],
        [["D"], "delete (entry, or a thread row)"],
        [["u", "⌃r", "⌘Z", "⌘⇧Z"], "undo / redo"],
        [["1–5", "0"], "stance / clear"],
        [["yy", "gx"], "copy text / open image"],
      ],
    ],
    [
      "Editing (vim)",
      [
        [["⌘↵", ":w"], "save"],
        [["Esc"], "insert, then normal, then the outline"],
        [["j", "k"], "past the edge: next / previous entry"],
        [[":q!"], "discard"],
        [[":plain"], "markdown as typed, or (again) live preview"],
        [[":pin 2w"], "pin what you're editing (saves it too)"],
        [["#1", "#5"], "stance for the new entry (↵)"],
        [["⇥"], "with a stance: filter the thread to the other side"],
        [["#"], "file into another thread (pick, ↵)"],
        [['#"…"'], "only threads, spaces allowed: one named like #pin or #3 too"],
        [["#pin"], "pin it there once sent, or overall at Today (#pin 2w, #pin always; ⌘↵ takes it as is)"],
        [["⌘T"], "find any thread to file into"],
      ],
    ],
    [
      "Window",
      [
        [[":dock", ":float"], ""],
        [[":side left|right"], ""],
        [[":width 300"], ""],
      ],
    ],
  ];

  /** In a pane of Context's side panel (ui.bare): not what's the Mac window's or Today's, nor the
   *  keys that would take the pane somewhere else. */
  const NOT_IN_A_PANE = new Set(["Anywhere", "Today", "Window"]);
  const GOES_ELSEWHERE = new Set(["Space", "⌃6", "-", "_", "T", "t", ":e name", "gp", "gd", "g'", "gt", "gL", "gl"]);
  const here = ui.bare
    ? groups
        .filter(([name]) => !NOT_IN_A_PANE.has(name))
        .map(([name, rows]): (typeof groups)[number] => [
          name,
          rows.filter(([keys]) => !GOES_ELSEWHERE.has(keys[0] ?? "")),
        ])
    : groups;

  let query = $state("");
  let input = $state<HTMLInputElement>();
  let searched = false;

  const words = $derived(readWords(query.split(/\s+/)));
  const shown = $derived(
    here
      .map(([name, rows]): (typeof groups)[number] => [
        name,
        rows.filter(([keys, what]) => hasWords(words, `${name} ${keys.join(" ")} ${what}`.toLowerCase())),
      ])
      .filter(([, rows]) => rows.length > 0),
  );

  function onkeydown(e: KeyboardEvent): void {
    if (e.key === "Escape" || (e.key === "?" && !query)) {
      e.preventDefault();
      closeOverlay();
    }
  }

  function oninput(): void {
    if (searched || !query) return;
    searched = true; // once each time ? opens
    used("help.search");
  }

  onMount(() => input?.focus());
</script>

<div
  class="scroll-quiet max-h-full overflow-y-auto rounded-lg border bg-popover px-2.5 py-2 text-popover-foreground shadow-lg"
>
  <input
    bind:this={input}
    bind:value={query}
    {onkeydown}
    {oninput}
    placeholder="Search keys…"
    spellcheck="false"
    class="mb-2 w-full rounded-md border border-border bg-transparent px-2 py-1 text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-ring"
  />
  {#if !shown.length}<div class="py-1 text-xs text-muted-foreground">No keys match “{query.trim()}”</div>{/if}
  {#each shown as [name, rows] (name)}
    <div class="mb-2 last:mb-0">
      <div class="mb-0.5 text-[0.625rem] font-medium tracking-wide text-muted-foreground uppercase">{name}</div>
      {#each rows as [keys, what] (keys.join())}
        <div class="flex items-start gap-2 py-0.5 text-xs/snug">
          <span class="flex w-[5.5rem] shrink-0 flex-wrap gap-0.5">
            {#each keys as k (k)}<Keys keys={k} />{/each}
          </span>
          <span class="text-muted-foreground {claudeFont(what)}">{what}</span>
        </div>
      {/each}
    </div>
  {/each}
  <div class="mt-1 text-[0.625rem] text-muted-foreground">Esc to close</div>
</div>

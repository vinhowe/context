<script lang="ts">
  import Keys from "./Keys.svelte";

  const groups: [string, [string[], string][]][] = [
    [
      "Anywhere",
      [
        [["⌥Space"], "write (entry box, from anywhere)"],
        [["⇧Esc"], "back to your app from anywhere"],
        [["⌥⇥"], "switch thread (hold, tap, release)"],
        [["⌥S"], "capture into current thread"],
        [["⌥P"], "dock to the side / float"],
        [["⌥⇧P", "H"], "hide / bring back (⌥Space also brings it back)"],
      ],
    ],
    [
      "Threads",
      [
        [["Space", ";"], "find / create thread"],
        [["⌃6"], "previous thread"],
        [["N"], "new thread inside this one"],
        [["-"], "back (again: further back)"],
        [["_"], "up to a thread this one is in"],
        [["F"], "put this thread in another (↵ toggles)"],
        [["T"], "focus tracking on / off"],
        [["t"], "record: I'm in this thread now"],
        [[":e name"], "go to or create"],
        [[":rename", ":open"], "rename / mark as pursuit"],
        [[":finish", ":letgo"], "finish for good / let go"],
      ],
    ],
    [
      "Today",
      [
        [["q"], "leave the thread, to Today (from another day too)"],
        [["[", "]"], "the day before / after"],
        [["c"], "commit to the day (45m 15:00 what done means)"],
        [["x"], "done that day / not done"],
        [["X", ":done"], "done, saying what happened (written in the thread)"],
        [["dd"], "in the day: off the plan, not that day, skip"],
        [[">"], "put off until a day (> fri waiting on Sam)"],
        [[":commit", ":defer"], "the same, typed"],
      ],
    ],
    [
      "Pins",
      [
        [["P", ":pin"], "pin in the thread it's shown under, or renew (2w, oct 31, always)"],
        [[":unpin"], "unpin"],
        [["'"], "every pin, due first, then by stance (↵ goes there)"],
        [["dd"], "on a pin in Pins due (Today) or in ': unpin"],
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
        [["/"], "filter this thread (#2, #<3, #>=4, #1-2, words)"],
        [["↑", "↓"], "in /: past filters; empty ↵ clears"],
      ],
    ],
    [
      "Entries",
      [
        [["i", "a"], "edit in place (start / end)"],
        [["e"], "edit in normal mode"],
        [["o"], "write a new entry"],
        [["b"], "edit thread notes"],
        [["s"], "capture into this thread"],
        [["f"], "also file into…"],
        [["m"], "move to another thread"],
        [["dd"], "remove from thread"],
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
        [["#1", "#5"], "stance for the new entry (↵)"],
        [["⇥"], "with a stance: filter the thread to the other side"],
        [["#"], "file into another thread (pick, ↵)"],
        [["#pin"], "pin it there once sent (#pin 2w, #pin always)"],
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
</script>

<div
  class="scroll-quiet max-h-full overflow-y-auto rounded-lg border bg-popover px-2.5 py-2 text-popover-foreground shadow-lg"
>
  {#each groups as [name, rows] (name)}
    <div class="mb-2 last:mb-0">
      <div class="mb-0.5 text-[0.625rem] font-medium tracking-wide text-muted-foreground uppercase">{name}</div>
      {#each rows as [keys, what] (keys.join())}
        <div class="flex items-start gap-2 py-0.5 text-xs/snug">
          <span class="flex w-[5.5rem] shrink-0 flex-wrap gap-0.5">
            {#each keys as k (k)}<Keys keys={k} />{/each}
          </span>
          <span class="text-muted-foreground">{what}</span>
        </div>
      {/each}
    </div>
  {/each}
  <div class="mt-1 text-[0.625rem] text-muted-foreground">? or Esc to close</div>
</div>

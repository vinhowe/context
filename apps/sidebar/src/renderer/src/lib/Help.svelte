<script lang="ts">
  // ? : every key, by group, with a search box that has the keyboard: type to keep only the rows
  // whose keys, words or group match (every word typed, fuzzily as the / filter does, or =word
  // exactly; case aside). Esc closes; so does ? while the box is empty, so ? ? still toggles. In a
  // pane of Context's side panel, only the keys that work there.
  import { Copy } from "@context/dev-review";
  import { FloatingSurface } from "@context/ui";
  import { hasWords, readWords } from "$shared/fuzzy";
  import { onMount } from "svelte";
  import { copyPlain, draftPlaceholder } from "./copy";
  import { closeOverlay, ui } from "./ui.svelte";
  import { used } from "./usage";
  import Keys from "./Keys.svelte";

  type HelpRow = [keys: string[], copyId: string];
  type HelpGroup = [id: string, nameId: string, rows: HelpRow[]];

  const groups: HelpGroup[] = [
    [
      "anywhere",
      "sidebar.help.group.anywhere",
      [
        [["right ⌘⌘"], "sidebar.help.item.anywhere_summon"],
        [["⇧Esc"], "sidebar.help.item.anywhere_yield"],
        [["⌥⇥"], "sidebar.help.item.anywhere_cycle"],
        [["⌥S"], "sidebar.help.item.anywhere_capture"],
        [["⌥P"], "sidebar.help.item.anywhere_dock"],
        [["⌥⇧P", "H"], "sidebar.help.item.anywhere_hide"],
      ],
    ],
    [
      "threads",
      "sidebar.help.group.threads",
      [
        [["Space", ";"], "sidebar.help.item.threads_find"],
        [["⌃6"], "sidebar.help.item.threads_prev"],
        [["N"], "sidebar.help.item.threads_new_inside"],
        [["S"], "sidebar.help.item.threads_split"],
        [["V"], "sidebar.help.item.threads_range"],
        [["-"], "sidebar.help.item.threads_back"],
        [["_"], "sidebar.help.item.threads_up"],
        [["F"], "sidebar.help.item.threads_in"],
        [[":e name"], "sidebar.help.item.threads_go_cmd"],
        [[":rename"], "sidebar.help.item.threads_rename"],
        [[":names"], "sidebar.help.item.threads_names"],
        [["x"], "sidebar.help.item.threads_cross"],
        [[":finish", ":letgo"], "sidebar.help.item.threads_finish"],
      ],
    ],
    [
      "today",
      "sidebar.help.group.today",
      [
        [["q"], "sidebar.help.item.today_leave"],
        [["[", "]"], "sidebar.help.item.today_day_step"],
        [["c"], "sidebar.help.item.today_commit"],
        [["wd", "ww", "wm"], "sidebar.help.item.today_span"],
        [["C"], "sidebar.help.item.today_todo"],
        [["r", "R"], "sidebar.help.item.today_start"],
        [["x"], "sidebar.help.item.today_done"],
        [["X", ":done"], "sidebar.help.item.today_done_saying"],
        [["dd"], "sidebar.help.item.today_remove"],
        [[":commit", ":defer"], "sidebar.help.item.today_commit_cmd"],
        [[":today"], "sidebar.help.item.today_today_cmd"],
        [[":due"], "sidebar.help.item.today_due"],
        [["L", ":lead"], "sidebar.help.item.today_lead"],
        [[":open"], "sidebar.help.item.today_open"],
        [["l", "↵"], "sidebar.help.item.today_quiet"],
      ],
    ],
    [
      "pins",
      "sidebar.help.group.pins",
      [
        [["P", ":pin"], "sidebar.help.item.pins_pin"],
        [[":unpin"], "sidebar.help.item.pins_unpin"],
        [["gp"], "sidebar.help.item.pins_jump"],
        [["gd"], "sidebar.help.item.pins_goto"],
        [["gf"], "sidebar.help.item.pins_goto_parent"],
        [["g'"], "sidebar.help.item.pins_all"],
        [["gt"], "sidebar.help.item.pins_threads"],
        [["gL"], "sidebar.help.item.pins_log"],
        [["gl"], "sidebar.help.item.pins_glance_wide"],
        [["↵"], "sidebar.help.item.pins_glance_enter"],
        [["⌃w s"], "sidebar.help.item.pins_pane_split"],
        [["⌃w j", "⌃w k", "⌃j", "⌃k"], "sidebar.help.item.pins_pane_move"],
        [["⌃w p"], "sidebar.help.item.pins_pane_prev"],
        [["⌃w ⌃w"], "sidebar.help.item.pins_pane_ctrl"],
        [["⌃w c", "⌃w o"], "sidebar.help.item.pins_pane_close"],
        [["⌃w T", ":window"], "sidebar.help.item.pins_pane_popout"],
        [["dd"], "sidebar.help.item.pins_unpin_dd"],
      ],
    ],
    [
      "outline",
      "sidebar.help.group.outline",
      [
        [["j", "k", "gg", "G"], "sidebar.help.item.outline_move"],
        [["⌃d", "⌃u"], "sidebar.help.item.outline_half_page"],
        [["l", "h"], "sidebar.help.item.outline_fold"],
        [["za", "zR", "zM"], "sidebar.help.item.outline_fold_all"],
        [["↵"], "sidebar.help.item.outline_enter"],
      ],
    ],
    [
      "filter",
      "sidebar.help.group.filter",
      [
        [["/"], "sidebar.help.item.filter_deep"],
        [["g/"], "sidebar.help.item.filter_own"],
        [["'"], "sidebar.help.item.filter_relevant"],
        [['"'], "sidebar.help.item.filter_pins"],
        [["#2", "#<3", "#>=4", "#1-2"], "sidebar.help.item.filter_tags"],
        [["=word"], "sidebar.help.item.filter_exact"],
        [["↑", "↓"], "sidebar.help.item.filter_history"],
      ],
    ],
    [
      "entries",
      "sidebar.help.group.entries",
      [
        [["i", "a"], "sidebar.help.item.entries_edit_insert"],
        [["e"], "sidebar.help.item.entries_edit_normal"],
        [["o", "O"], "sidebar.help.item.entries_new_row"],
        [["n"], "sidebar.help.item.entries_box"],
        [["⇥", "⇧⇥"], "sidebar.help.item.entries_indent"],
        [["b"], "sidebar.help.item.entries_notes"],
        [["s"], "sidebar.help.item.entries_capture"],
        [["f"], "sidebar.help.item.entries_file"],
        [["m"], "sidebar.help.item.entries_move"],
        [["dd"], "sidebar.help.item.entries_remove"],
        [["J", "K"], "sidebar.help.item.entries_reorder"],
        [["D"], "sidebar.help.item.entries_delete"],
        [["u", "⌃r", "⌘Z", "⌘⇧Z"], "sidebar.help.item.entries_undo"],
        [["1–5", "0"], "sidebar.help.item.entries_stance"],
        [["yy", "gx"], "sidebar.help.item.entries_copy_open"],
      ],
    ],
    [
      "editing",
      "sidebar.help.group.editing",
      [
        [["⌘↵", ":w"], "sidebar.help.item.editing_save"],
        [["Esc"], "sidebar.help.item.editing_esc"],
        [["j", "k"], "sidebar.help.item.editing_boundary"],
        [[":q!"], "sidebar.help.item.editing_discard"],
        [[":plain"], "sidebar.help.item.editing_plain"],
        [[":pin 2w"], "sidebar.help.item.editing_pin"],
        [["#1", "#5"], "sidebar.help.item.editing_mention_stance"],
        [["⇥"], "sidebar.help.item.editing_preview_filter"],
        [["#"], "sidebar.help.item.editing_mention"],
        [['#"…"'], "sidebar.help.item.editing_mention_quoted"],
        [["#pin"], "sidebar.help.item.editing_mention_pin"],
        [["⌃T"], "sidebar.help.item.editing_find_thread"],
      ],
    ],
    [
      "window",
      "sidebar.help.group.window",
      [
        [[":dock", ":float"], ""],
        [[":side left|right"], ""],
        [[":width 300"], ""],
      ],
    ],
  ];

  /** In a pane of Context's side panel (ui.bare): not what's the Mac window's or Today's, nor the
   *  keys that would take the pane somewhere else. */
  const NOT_IN_A_PANE = new Set(["anywhere", "today", "window"]);
  const GOES_ELSEWHERE = new Set([
    "Space",
    "⌃6",
    "-",
    "_",
    "T",
    "t",
    ":e name",
    "gp",
    "gd",
    "gf",
    "g'",
    "gt",
    "gL",
    "gl",
  ]);
  const here = ui.bare
    ? groups
        .filter(([id]) => !NOT_IN_A_PANE.has(id))
        .map(([id, nameId, rows]): HelpGroup => [
          id,
          nameId,
          rows.filter(([keys]) => !GOES_ELSEWHERE.has(keys[0] ?? "")),
        ])
    : groups;

  let query = $state("");
  let input = $state<HTMLInputElement>();
  let searched = false;

  const words = $derived(readWords(query.split(/\s+/)));
  const shown = $derived(
    here
      .map(([id, nameId, rows]): HelpGroup => {
        const groupName = copyPlain(nameId);
        return [
          id,
          nameId,
          rows.filter(([keys, copyId]) =>
            hasWords(words, `${groupName} ${keys.join(" ")} ${copyId ? copyPlain(copyId) : ""}`.toLowerCase()),
          ),
        ];
      })
      .filter(([, , rows]) => rows.length > 0),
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

<FloatingSurface kind="dialog" class="scroll-quiet max-h-full overflow-y-auto">
  <input
    bind:this={input}
    bind:value={query}
    {onkeydown}
    {oninput}
    placeholder={copyPlain("sidebar.help.search_placeholder")}
    spellcheck="false"
    class="mb-2 w-full rounded-md border border-border bg-transparent px-2 py-1 text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-ring {draftPlaceholder(
      'sidebar.help.search_placeholder',
    )}"
  />
  {#if !shown.length}<div class="py-1 text-xs text-muted-foreground">
      <Copy id="sidebar.help.no_match" params={{ query: query.trim() }} />
    </div>{/if}
  {#each shown as [id, nameId, rows] (id)}
    <div class="mb-2 last:mb-0">
      <div class="mb-0.5 text-[0.625rem] font-medium tracking-wide text-muted-foreground uppercase">
        <Copy id={nameId} />
      </div>
      {#each rows as [keys, copyId] (keys.join())}
        <div class="flex items-start gap-2 py-0.5 text-xs/snug">
          <span class="flex w-[5.5rem] shrink-0 flex-wrap gap-0.5">
            {#each keys as k (k)}<Keys keys={k} />{/each}
          </span>
          <span class="text-muted-foreground">
            {#if copyId}<Copy id={copyId} />{/if}
          </span>
        </div>
      {/each}
    </div>
  {/each}
  <div class="mt-1 text-[0.625rem] text-muted-foreground"><Copy id="sidebar.help.close" /></div>
</FloatingSurface>

<script lang="ts">
  import ArrowDown from "@lucide/svelte/icons/arrow-down";
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import CornerDownLeft from "@lucide/svelte/icons/corner-down-left";
  import ListChecks from "@lucide/svelte/icons/list-checks";
  import Plus from "@lucide/svelte/icons/plus";
  import Search from "@lucide/svelte/icons/search";
  import X from "@lucide/svelte/icons/x";
  import { onMount, tick } from "svelte";

  import { nav } from "../keys/nav.svelte";
  import { Kbd } from "../lib/components/ui/kbd";
  import { copy, plain, type CopyRef } from "../lib/copy";
  import { mruStore } from "../lib/mru.svelte";
  import {
    highlightRuns,
    initialQuickIndex,
    rankQuickItems,
    type QuickAction,
    type QuickActionId,
    type QuickSection,
    type SwitchTarget,
  } from "../lib/switcher";
  import { cn } from "../lib/utils";
  import SwitcherRow from "./SwitcherRow.svelte";
  import Text from "./Text.svelte";

  const {
    targets,
    currentKey,
    onSelectTarget,
    onSelectAction,
  }: {
    targets: readonly SwitchTarget[];
    currentKey: string | null;
    onSelectTarget: (target: SwitchTarget) => void;
    onSelectAction: (action: QuickActionId) => void;
  } = $props();

  let query = $state("");
  let inputEl: HTMLInputElement | undefined = $state();
  let listEl: HTMLElement | undefined = $state();

  const actions = $derived<readonly QuickAction[]>([
    {
      kind: "action",
      key: "action:newThread",
      actionId: "newThread",
      title: plain(copy("agents.switcher.action_new_thread")),
      shortcut: "gn",
      keywords: "new start thread agent compose",
    },
    {
      kind: "action",
      key: "action:goIssues",
      actionId: "goIssues",
      title: plain(copy("agents.switcher.action_issues")),
      shortcut: "gi",
      keywords: "issues backlog ready list",
    },
    {
      kind: "action",
      key: "action:goVerify",
      actionId: "goVerify",
      title: plain(copy("agents.switcher.action_verify")),
      shortcut: "gv",
      keywords: "verify review queue approve",
    },
  ]);

  const rows = $derived(
    rankQuickItems({
      targets,
      actions,
      mruKeys: mruStore.entries,
      query,
    }),
  );

  const grouped = $derived(query.trim() === "");
  let selected = $derived(initialQuickIndex(rows, query, currentKey));

  const SECTION_COPY: Record<QuickSection, CopyRef> = {
    recent: copy("agents.switcher.section_recent"),
    issues: copy("agents.switcher.section_issues"),
    threads: copy("agents.switcher.section_threads"),
    actions: copy("agents.switcher.section_actions"),
  };

  function close(): void {
    mruStore.close();
    nav.leaveEditor();
  }

  function step(delta: number): void {
    if (rows.length === 0) return;
    selected = (selected + delta + rows.length) % rows.length;
  }

  function choose(index: number): void {
    const entry = rows[index];
    if (!entry) return;
    mruStore.close();
    if (entry.item.kind === "action") onSelectAction(entry.item.actionId);
    else onSelectTarget(entry.item);
    nav.leaveEditor();
  }

  function stepFromKey(event: KeyboardEvent): number {
    if (event.key === "ArrowDown") return 1;
    if (event.key === "ArrowUp") return -1;
    if (event.ctrlKey) {
      const key = event.key.toLowerCase();
      return key === "n" ? 1 : key === "p" ? -1 : 0;
    }
    if (event.key === "Tab" && !event.metaKey) return event.shiftKey ? -1 : 1;
    return 0;
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === "Escape" || (event.ctrlKey && event.key.toLowerCase() === "c")) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const delta = stepFromKey(event);
    if (delta !== 0) {
      event.preventDefault();
      event.stopPropagation();
      step(delta);
      return;
    }
    if (event.key === "Enter" && !event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      choose(selected);
    }
  }

  onMount(() => {
    inputEl?.focus();
  });

  $effect(() => {
    const targetIdx = selected;
    void tick().then(() => {
      listEl?.querySelector<HTMLElement>(`[data-index="${targetIdx}"]`)?.scrollIntoView({ block: "nearest" });
    });
  });
</script>

<div
  class="fixed inset-0 z-50 flex justify-center bg-background/55 pt-[14vh] backdrop-blur-[1px]"
  role="dialog"
  aria-modal="true"
  aria-label={plain(copy("agents.switcher.title"))}
  tabindex={-1}
  data-modal-dialog="true"
  data-quick-switcher
  onpointerdown={(event) => {
    if (event.target === event.currentTarget) close();
  }}
>
  <div
    class="flex h-fit max-h-[64vh] w-[min(38rem,92vw)] flex-col overflow-hidden rounded-popover border border-border bg-popover text-popover-foreground shadow-2xl"
  >
    <div class="flex h-11 shrink-0 items-center gap-2.5 border-b px-3.5">
      <Search class="size-4 shrink-0 text-muted-foreground" />
      <input
        bind:this={inputEl}
        bind:value={query}
        type="text"
        spellcheck="false"
        autocomplete="off"
        placeholder={plain(copy("agents.switcher.placeholder"))}
        aria-label={plain(copy("agents.switcher.title"))}
        onkeydown={onKeyDown}
        class="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
      />
      {#if query}
        <button
          type="button"
          tabindex={-1}
          aria-label="Clear search"
          class="flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          onclick={() => {
            query = "";
            inputEl?.focus();
          }}
        >
          <X class="size-3.5" />
        </button>
      {/if}
      <span class="shrink-0 text-[0.6875rem] text-muted-foreground tabular-nums">{rows.length}</span>
      <Kbd>Esc</Kbd>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto py-1.5" role="listbox" bind:this={listEl}>
      {#each rows as entry, idx (entry.item.key)}
        {#if grouped && (idx === 0 || rows[idx - 1]?.section !== entry.section)}
          <div
            class="px-3.5 pt-2 pb-1 text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase first:pt-1"
          >
            <Text text={SECTION_COPY[entry.section]} />
          </div>
        {/if}
        <button
          type="button"
          role="option"
          aria-selected={idx === selected}
          tabindex={-1}
          data-index={idx}
          data-switch-key={entry.item.key}
          class={cn(
            "flex w-full items-center gap-2.5 border-l-2 border-transparent px-3.5 py-1.5 text-left text-xs transition-colors",
            idx === selected ? "border-l-primary bg-accent/80 text-accent-foreground" : "hover:bg-accent/40",
          )}
          onpointermove={() => {
            if (selected !== idx) selected = idx;
          }}
          onclick={() => choose(idx)}
        >
          {#if entry.item.kind === "action"}
            <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
              {#if entry.item.actionId === "newThread"}
                <Plus class="size-3.5" />
              {:else if entry.item.actionId === "goVerify"}
                <CircleCheck class="size-3.5" />
              {:else}
                <ListChecks class="size-3.5" />
              {/if}
            </span>
            <span class="min-w-0 flex-1 truncate font-medium text-foreground">
              {#each highlightRuns(entry.item.title, entry.positions) as run, runIdx (runIdx)}
                <span class={cn(run.hit && "font-semibold text-foreground underline underline-offset-2")}>
                  {run.text}
                </span>
              {/each}
            </span>
            <Kbd>{entry.item.shortcut}</Kbd>
          {:else}
            <SwitcherRow target={entry.item} positions={entry.positions} isCurrent={entry.item.key === currentKey} />
          {/if}
        </button>
      {:else}
        <p class="px-3.5 py-6 text-center text-xs text-muted-foreground">
          <Text
            text={query.trim()
              ? copy("agents.switcher.no_match", { query: query.trim() })
              : copy("agents.switcher.empty")}
          />
        </p>
      {/each}
    </div>

    <div class="flex h-7 shrink-0 items-center gap-3 border-t px-3.5 text-[0.625rem] text-muted-foreground">
      <span class="flex items-center gap-1">
        <Kbd><ArrowUp /></Kbd><Kbd><ArrowDown /></Kbd><Kbd>Tab</Kbd>
        <Text text={copy("agents.switcher.move")} />
      </span>
      <span class="flex items-center gap-1">
        <Kbd><CornerDownLeft /></Kbd>
        <Text text={copy("agents.switcher.open")} />
      </span>
      <span class="flex items-center gap-1">
        <Kbd>Esc</Kbd>
        <Text text={copy("agents.switcher.close")} />
      </span>
      <span class="ml-auto flex items-center gap-1">
        <Kbd>Ctrl+Tab</Kbd>
        <Text text={copy("agents.mru.title")} />
      </span>
    </div>
  </div>
</div>

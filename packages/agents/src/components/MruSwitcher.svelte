<script lang="ts">
  import Clock from "@lucide/svelte/icons/clock";
  import { onMount } from "svelte";

  import { nav } from "../keys/nav.svelte";
  import { revealElement } from "../keys/reveal";
  import { Kbd } from "../lib/components/ui/kbd";
  import { copy, plain } from "../lib/copy";
  import { mruStore } from "../lib/mru.svelte";
  import type { SwitchTarget } from "../lib/switcher";
  import SwitcherRow from "./SwitcherRow.svelte";
  import Text from "./Text.svelte";

  const {
    currentKey,
    onCommit,
  }: {
    currentKey: string | null;
    onCommit: (target: SwitchTarget) => void;
  } = $props();

  let dialogEl: HTMLElement | undefined = $state();
  let listEl: HTMLElement | undefined = $state();
  let lastPointerX = -1;
  let lastPointerY = -1;
  const items = $derived(mruStore.mruItems);
  const selected = $derived(mruStore.mruIndex);
  const pending = $derived(mruStore.mruPending);

  function close(): void {
    mruStore.close();
    nav.leaveEditor();
  }

  function pick(index: number): void {
    mruStore.hoverMru(index);
    const chosen = mruStore.commitMru();
    if (chosen) onCommit(chosen);
    nav.leaveEditor();
  }

  function onRowPointerMove(event: PointerEvent, idx: number): void {
    if (event.clientX === lastPointerX && event.clientY === lastPointerY) return;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    mruStore.hoverMru(idx);
  }

  onMount(() => {
    dialogEl?.focus({ preventScroll: true });
  });

  $effect(() => {
    if (!listEl) return;
    revealElement(listEl, listEl.querySelector<HTMLElement>(`[data-index="${selected}"]`), 6);
  });
</script>

<div
  bind:this={dialogEl}
  class="fixed inset-0 z-50 flex items-center justify-center bg-background/40 outline-none"
  role="dialog"
  aria-modal="true"
  aria-label={plain(copy("agents.mru.title"))}
  tabindex={-1}
  data-modal-dialog="true"
  data-mru-switcher
  onpointerdown={(event) => {
    if (event.target === event.currentTarget) close();
  }}
>
  <div
    class="flex h-fit max-h-[60vh] w-[min(34rem,90vw)] flex-col overflow-hidden rounded-popover border border-border bg-popover text-popover-foreground shadow-2xl"
  >
    <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b px-3.5">
      <span class="flex items-center gap-1.5 text-xs font-medium text-foreground">
        <Clock class="size-3.5 text-muted-foreground" />
        <Text text={copy("agents.mru.title")} />
      </span>
      <span class="flex items-center gap-2 text-[0.6875rem] text-muted-foreground">
        {#if pending}
          <span data-mru-pending class="font-medium text-foreground tabular-nums">{pending}</span>
        {/if}
        <Text text={copy("agents.mru.release_hint")} />
      </span>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto py-1.5" role="listbox" bind:this={listEl}>
      {#each items as item, idx (item.key)}
        <button
          type="button"
          role="option"
          aria-selected={idx === selected}
          tabindex={-1}
          data-index={idx}
          data-mru-key={item.key}
          class="flex w-full items-center gap-2.5 border-l-2 border-transparent px-3.5 py-1.5 text-left text-xs hover:bg-accent/40 aria-selected:border-l-primary aria-selected:bg-accent/85 aria-selected:text-accent-foreground aria-selected:hover:bg-accent/85"
          onpointermove={(event) => onRowPointerMove(event, idx)}
          onclick={() => pick(idx)}
        >
          <SwitcherRow target={item} isCurrent={item.key === currentKey} />
        </button>
      {/each}
    </div>

    <div class="flex h-7 shrink-0 items-center gap-3 border-t px-3.5 text-[0.625rem] text-muted-foreground">
      <span class="flex items-center gap-1">
        <Kbd>Ctrl+J</Kbd><Kbd>Ctrl+K</Kbd><Kbd>Tab</Kbd>
        <Text text={copy("agents.mru.cycle")} />
      </span>
      <span class="flex items-center gap-1">
        <Kbd>Ctrl+D</Kbd><Kbd>Ctrl+U</Kbd>
        <Text text={copy("agents.mru.page")} />
      </span>
      <span class="ml-auto flex items-center gap-1">
        <Kbd>Esc</Kbd><Kbd>Ctrl+C</Kbd>
        <Text text={copy("agents.mru.cancel")} />
      </span>
    </div>
  </div>
</div>

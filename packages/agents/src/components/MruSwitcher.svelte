<script lang="ts">
  import { onMount } from "svelte";

  import { Icon, Kbd } from "@context/ui";
  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { mruStore } from "../lib/mru.svelte";
  import type { SwitchTarget } from "../lib/switcher";
  import PaletteDialog from "./PaletteDialog.svelte";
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
</script>

<PaletteDialog
  onDialogEl={(el: HTMLElement | undefined) => {
    dialogEl = el;
  }}
  selectedIndex={selected}
  backdropClass="items-center bg-background/40"
  surfaceClass="max-h-[60vh] w-[min(34rem,90vw)]"
  headerClass="h-9 justify-between gap-2"
  role="dialog"
  aria-modal="true"
  aria-label={plain(copy("agents.mru.title"))}
  tabindex={-1}
  data-modal-dialog="true"
  data-mru-switcher
  onClose={close}
>
  {#snippet header()}
    <span class="flex items-center gap-1.5 text-xs font-medium text-foreground">
      <Icon name="clock" class="size-3.5 text-muted-foreground" />
      <Text text={copy("agents.mru.title")} />
    </span>
    <span class="flex items-center gap-2 text-[0.6875rem] text-muted-foreground">
      {#if pending}
        <span data-mru-pending class="font-medium text-foreground tabular-nums">{pending}</span>
      {/if}
      <Text text={copy("agents.mru.release_hint")} />
    </span>
  {/snippet}

  {#each items as item, idx (item.key)}
    <button
      type="button"
      role="option"
      aria-selected={idx === selected}
      tabindex={-1}
      data-index={idx}
      data-mru-key={item.key}
      class="flex w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-pod-hover aria-selected:bg-pod-hover aria-selected:text-foreground"
      onpointermove={(event) => onRowPointerMove(event, idx)}
      onclick={() => pick(idx)}
    >
      <SwitcherRow target={item} isCurrent={item.key === currentKey} />
    </button>
  {/each}

  {#snippet footer()}
    <span class="flex items-center gap-1">
      <Kbd>Ctrl+J</Kbd><Kbd>Ctrl+K</Kbd><Kbd>Tab</Kbd><Text text={copy("agents.mru.cycle")} />
    </span>
    <span class="flex items-center gap-1">
      <Kbd>Ctrl+D</Kbd><Kbd>Ctrl+U</Kbd><Text text={copy("agents.mru.page")} />
    </span>
    <span class="ml-auto flex items-center gap-1">
      <Kbd>Esc</Kbd><Kbd>Ctrl+C</Kbd><Text text={copy("agents.mru.cancel")} />
    </span>
  {/snippet}
</PaletteDialog>

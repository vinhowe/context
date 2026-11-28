<script lang="ts">
  import { onMount } from "svelte";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";

  const {
    title,
    onCommit,
    onCancel,
  }: {
    title: string;
    onCommit: (nextTitle: string) => void;
    onCancel: () => void;
  } = $props();

  let draft = $state("");
  let inputEl: HTMLInputElement | undefined = $state();
  let settled = false;

  onMount(() => {
    draft = title;
    if (!inputEl) return;
    inputEl.value = title;
    inputEl.focus();
    inputEl.select();
  });

  function commit(restoreFocus: boolean): void {
    if (settled) return;
    settled = true;
    onCommit(draft);
    if (restoreFocus) nav.leaveEditor();
  }

  function cancel(): void {
    if (settled) return;
    settled = true;
    onCancel();
    nav.leaveEditor();
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      commit(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }
</script>

<input
  bind:this={inputEl}
  bind:value={draft}
  type="text"
  aria-label={plain(copy("agents.sidebar.rename_label"))}
  data-thread-rename-input
  class="h-5 min-w-0 flex-1 rounded-control border border-primary bg-background px-1.5 text-xs text-foreground outline-none"
  onclick={(event) => event.stopPropagation()}
  onpointerdown={(event) => event.stopPropagation()}
  oncontextmenu={(event) => event.stopPropagation()}
  onkeydown={onKeyDown}
  onblur={() => commit(false)}
/>

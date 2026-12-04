<script lang="ts">
  // Compact Raycast-style inline action menu for the highlighted thread row inside Switcher.svelte.
  import { Icon, type IconName } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { titleOf, type Entry } from "$shared/model";
  import { listStep } from "@context/ui/keys";
  import Keys from "./Keys.svelte";
  import { openMerge, openRename } from "./pickers";
  import { store } from "./store.svelte";
  import { canModifyThread, deleteThreadEntry, toggleFinishThread } from "./thread-ops";
  import { used } from "./usage";

  const {
    entry,
    onopen,
    onback,
  }: {
    entry: Entry;
    onopen: () => void;
    onback: () => void;
  } = $props();

  interface RowAction {
    id: string;
    copyId: string;
    icon: IconName;
    keys: string;
    shortcut?: string;
    danger?: boolean;
    run: () => void | Promise<void>;
  }

  const modifiable = $derived(canModifyThread(entry));
  const resolved = $derived(entry.state === "resolved");

  const actions = $derived.by((): RowAction[] => {
    const out: RowAction[] = [
      { id: "open", copyId: "sidebar.switcher.action_open", icon: "arrow-right", keys: "↵", run: onopen },
    ];
    if (modifiable) {
      out.push(
        {
          id: "merge",
          copyId: "sidebar.switcher.action_merge",
          icon: "git-branch",
          keys: "m",
          shortcut: "m",
          run: () => openMerge(entry),
        },
        {
          id: "rename",
          copyId: "sidebar.switcher.action_rename",
          icon: "pencil",
          keys: "r",
          shortcut: "r",
          run: () => openRename(entry),
        },
      );
    }
    if (!store.model.buffers.has(entry.id)) {
      out.push({
        id: "finish",
        copyId: resolved ? "sidebar.switcher.action_reopen" : "sidebar.switcher.action_finish",
        icon: "check",
        keys: "f",
        shortcut: "f",
        run: async () => {
          used(resolved ? "thread.open" : "thread.finish", "switcher");
          await toggleFinishThread(entry);
          onback();
        },
      });
    }
    if (modifiable) {
      out.push({
        id: "delete",
        copyId: "sidebar.switcher.action_delete",
        icon: "trash",
        keys: "⌘⌫",
        danger: true,
        run: async () => {
          used("thread.delete", "switcher");
          await deleteThreadEntry(entry);
          onback();
        },
      });
    }
    return out;
  });

  let sel = $state(0);

  const isDismiss = (e: KeyboardEvent): boolean =>
    e.key === "Escape" ||
    e.key === "Tab" ||
    (e.ctrlKey && e.key === "c") ||
    ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k");

  const isDelete = (e: KeyboardEvent): boolean => (e.metaKey || e.ctrlKey) && e.key === "Backspace";

  function runShortcut(e: KeyboardEvent): boolean {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    const hit = actions.find((a) => a.shortcut === e.key.toLowerCase());
    if (!hit) return false;
    e.preventDefault();
    void hit.run();
    return true;
  }

  export function handleKeydown(e: KeyboardEvent): void {
    const step = listStep(e);
    if (step) {
      e.preventDefault();
      sel = (sel + step + actions.length) % actions.length;
      return;
    }
    if (isDismiss(e)) {
      e.preventDefault();
      onback();
      return;
    }
    if (isDelete(e)) {
      e.preventDefault();
      void actions.find((a) => a.id === "delete")?.run();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      void actions[sel]?.run();
      return;
    }
    runShortcut(e);
  }
</script>

<div class="flex flex-col p-1">
  <div class="flex items-center justify-between gap-2 px-2 py-1 text-3xs text-muted-foreground">
    <span class="min-w-0 truncate font-medium text-foreground">{titleOf(entry)}</span>
    <Keys keys="Esc" class="h-3.5 shrink-0" />
  </div>
  {#each actions as action, i (action.id)}
    <button
      type="button"
      tabindex={-1}
      class="flex min-h-7 w-full items-center gap-2 rounded-control px-2 py-1 text-left text-xs transition-colors {i ===
      sel
        ? 'bg-pod-hover text-foreground'
        : action.danger
          ? 'text-destructive/90 hover:bg-pod-hover'
          : 'text-foreground/85 hover:bg-pod-hover'}"
      onmouseenter={() => (sel = i)}
      onclick={() => void action.run()}
    >
      <Icon
        name={action.icon}
        class="size-3.5 shrink-0 {action.danger ? 'text-destructive' : 'text-muted-foreground'}"
      />
      <span class="min-w-0 flex-1 truncate"><Copy id={action.copyId} /></span>
      <Keys keys={action.keys} class="h-3.5 shrink-0" />
    </button>
  {/each}
</div>

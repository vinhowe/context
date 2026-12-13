<script lang="ts">
  import { sidebar } from "$lib/ipc";
  // Full Outliner mounted inside the primary Context window (#context): shares the same LiveStore and
  // keyboard model as the sidebar edge strip without taking over window-level shortcuts or chores.
  import { onMount, tick } from "svelte";
  import { afterFocusLoss } from "@context/ui";
  import type { Id } from "$shared/model";
  import { onKeydown } from "./bindings";
  import { copyPlain } from "./copy";
  import Composer from "./Composer.svelte";
  import { watchDrops } from "./drop";
  import ModeLine from "./ModeLine.svelte";
  import Overlays from "./Overlays.svelte";
  import Pane from "./Pane.svelte";
  import { panes } from "./panes.svelte";
  import { connect } from "./signals";
  import { store } from "./store.svelte";
  import { focusRoot, ui } from "./ui.svelte";
  import { switchTo, view } from "./view.svelte";
  import { sawThread } from "./viewed.svelte";

  const {
    active,
    targetThread = null,
    compact = false,
    autoFocus = true,
    onSecretChange,
  }: {
    active: boolean;
    targetThread?: { id: Id; seq: number } | null;
    compact?: boolean;
    autoFocus?: boolean;
    onSecretChange?: (secret: boolean) => void;
  } = $props();

  ui.inContextWindow = true;
  let hostEl: HTMLDivElement | undefined = $state();
  const multiPane = $derived(!compact && panes.list.length > 1);
  const secret = $derived(panes.list.some((p) => p.view.secret || p.outline.hasActivePeek));

  onMount(() => {
    const stopConnect = connect({ apart: true, noAutoFocus: !autoFocus });
    const stopDrops = hostEl ? watchDrops(hostEl) : undefined;
    const onWindowBlur = () => {
      ui.windowFocused = false;
    };
    const onWindowFocus = () => {
      if (active && hostEl?.contains(document.activeElement)) ui.windowFocused = true;
    };
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
    return () => {
      stopConnect();
      stopDrops?.();
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
      ui.inContextWindow = false;
    };
  });

  $effect(() => {
    if (onSecretChange) {
      onSecretChange(secret);
      return () => onSecretChange(false);
    }
    sidebar.inPrivate(secret);
    if (secret) document.documentElement.dataset.private = "";
    else delete document.documentElement.dataset.private;
    return undefined;
  });

  $effect(() => {
    if (!active) {
      ui.windowFocused = false;
      return;
    }
    if (!autoFocus) return;
    let cancelled = false;
    void tick().then(() => {
      if (!cancelled) focusRoot();
    });
    return () => {
      cancelled = true;
    };
  });

  let appliedSeq = 0;
  $effect(() => {
    if (!targetThread || !store.ready || targetThread.seq === appliedSeq) return;
    appliedSeq = targetThread.seq;
    switchTo(targetThread.id);
  });

  $effect.pre(() => {
    if (view.id) sawThread(view.id);
  });

  export function focus(): void {
    focusRoot();
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (!active || document.querySelector("[data-modal-dialog]") !== null) return;
    onKeydown(e);
  }

  function handleFocusOut(e: FocusEvent): void {
    afterFocusLoss(
      hostEl,
      e,
      (disconnected) => {
        if (!disconnected || !document.activeElement?.closest("[data-outliner-embedded]")) {
          ui.windowFocused = false;
        }
      },
      { whenDisconnected: true },
    );
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (root outliner region owns vim keyboard navigation, including g-chords and ?) -->
<div
  bind:this={hostEl}
  data-key-scope="exclusive"
  data-outliner-embedded
  role="region"
  aria-label={copyPlain("sidebar.embedded.outliner_label")}
  tabindex="-1"
  class="relative flex min-h-0 flex-1 flex-col {compact
    ? 'bg-sidebar text-sidebar-foreground'
    : 'bg-background text-foreground'} text-[13px]/[1.45] outline-none select-none"
  onkeydown={handleKeydown}
  onfocusin={() => {
    ui.windowFocused = true;
  }}
  onfocusout={handleFocusOut}
>
  <div
    bind:this={ui.root}
    tabindex="-1"
    class="relative flex min-h-0 flex-1 flex-col outline-none {compact || multiPane
      ? 'w-full'
      : 'mx-auto w-full max-w-3xl px-2'}"
  >
    <div class="flex min-h-0 flex-1 {multiPane ? 'flex-row' : 'flex-col'}">
      {#each panes.list as pane, i (pane)}
        <Pane {pane} last={i === panes.list.length - 1} horizontal={multiPane} />
      {/each}
    </div>
    <div
      aria-hidden="true"
      class="fade-bottom-canvas pointer-events-none absolute inset-x-0 bottom-0 z-10 {ui.composerFocused
        ? 'h-40'
        : 'h-24'}"
    ></div>
    <div class="pointer-events-none absolute inset-x-2 bottom-2 z-20 flex flex-col gap-1.5">
      <ModeLine part="toast" />
      <Composer />
      <ModeLine part="rail" />
    </div>
  </div>
  <Overlays />
</div>

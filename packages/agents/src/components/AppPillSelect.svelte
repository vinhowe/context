<script lang="ts">
  import { copy, plain } from "../lib/copy";
  import { ISSUE_APPS, issueAppSpec, type IssueAppId } from "../lib/issueApps";
  import { FloatingSurface, Icon, cn, watch } from "@context/ui";
  import AppIcon from "./AppIcon.svelte";
  import Text from "./Text.svelte";

  const {
    value,
    onChange,
  }: {
    value: IssueAppId | null;
    onChange: (next: IssueAppId | null) => void;
  } = $props();

  let open = $state(false);
  let rootEl: HTMLDivElement | undefined = $state();

  const activeSpec = $derived(value ? issueAppSpec(value) : null);

  function pick(next: IssueAppId | null): void {
    onChange(next);
    open = false;
  }

  watch(
    () => open,
    (isOpen) => {
      if (!isOpen) return;
      const onPointerDown = (event: PointerEvent) => {
        if (rootEl && event.target instanceof Node && !rootEl.contains(event.target)) open = false;
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          open = false;
        }
      };
      window.addEventListener("pointerdown", onPointerDown, true);
      window.addEventListener("keydown", onKeyDown, true);
      return () => {
        window.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("keydown", onKeyDown, true);
      };
    },
  );
</script>

<div class="relative inline-flex items-center" bind:this={rootEl}>
  {#if activeSpec}
    <div
      data-app-pill={activeSpec.id}
      class="inline-flex h-6 items-center overflow-hidden rounded-control border border-primary/40 bg-primary/10 text-xs text-foreground"
    >
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onclick={() => (open = !open)}
        class="inline-flex h-full items-center gap-1.5 px-2 font-medium transition-colors hover:bg-primary/15"
      >
        <AppIcon id={activeSpec.id} class="size-3 shrink-0 text-primary" />
        <span>{activeSpec.label}</span>
      </button>
      <button
        type="button"
        aria-label={plain(copy("agents.issues.app_clear_label"))}
        onclick={() => pick(null)}
        class="inline-flex h-full items-center border-l border-primary/25 px-1.5 text-muted-foreground transition-colors hover:bg-primary/15 hover:text-foreground"
      >
        <Icon name="x" class="size-3" />
      </button>
    </div>
  {:else}
    <button
      type="button"
      data-app-pill="none"
      aria-haspopup="listbox"
      aria-expanded={open}
      onclick={() => (open = !open)}
      class="inline-flex h-6 items-center gap-1 rounded-control border border-dashed bg-background px-2 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
    >
      <Icon name="at-sign" class="size-3 shrink-0" />
      <Text text={copy("agents.issues.app_button")} />
      <Icon name="chevron-down" class="size-3 shrink-0 opacity-70" />
    </button>
  {/if}

  {#if open}
    <FloatingSurface
      kind="menu"
      role="listbox"
      aria-label={plain(copy("agents.issues.app_choose_label"))}
      class="absolute bottom-full left-0 z-30 mb-1 min-w-44 text-xs"
    >
      {#each ISSUE_APPS as spec (spec.id)}
        {@const selected = value === spec.id}
        <button
          type="button"
          role="option"
          aria-selected={selected}
          onclick={() => pick(selected ? null : spec.id)}
          class={cn(
            "flex w-full items-center gap-2 rounded-control px-2 py-1 text-left transition-colors",
            selected ? "bg-pod-hover font-medium text-foreground" : "text-foreground hover:bg-pod-hover",
          )}
        >
          <AppIcon id={spec.id} class="size-3.5 shrink-0 text-muted-foreground" />
          <span>{spec.label}</span>
          <span class="ml-auto text-2xs text-muted-foreground">{spec.mention}</span>
          {#if selected}<Icon name="check" class="size-3 shrink-0 text-primary" />{/if}
        </button>
      {/each}
    </FloatingSurface>
  {/if}
</div>

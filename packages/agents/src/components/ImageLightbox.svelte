<script lang="ts">
  import { onMount } from "svelte";

  import { Button, Icon, Kbd } from "@context/ui";
  import { copy, plain } from "../lib/copy";
  import Text from "./Text.svelte";

  export interface LightboxItem {
    readonly src: string;
    readonly label: string;
    readonly caption?: string | undefined;
  }

  const {
    items,
    index,
    onSelect,
    onClose,
  }: {
    items: readonly LightboxItem[];
    index: number;
    onSelect: (next: number) => void;
    onClose: () => void;
  } = $props();

  const current = $derived(items[index] ?? items[0] ?? null);
  const multiple = $derived(items.length > 1);

  function step(delta: number): void {
    if (items.length <= 1) return;
    onSelect((index + delta + items.length) % items.length);
  }

  const CLOSE_KEYS = new Set(["Escape", "q"]);
  const PREV_KEYS = new Set(["ArrowLeft", "h", "k"]);
  const NEXT_KEYS = new Set(["ArrowRight", "l", "j", " "]);

  function handleKeyDown(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const action = CLOSE_KEYS.has(event.key)
      ? onClose
      : PREV_KEYS.has(event.key)
        ? () => step(-1)
        : NEXT_KEYS.has(event.key)
          ? () => step(1)
          : null;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  onMount(() => {
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  });
</script>

{#if current}
  <div
    data-modal-dialog="true"
    role="dialog"
    aria-modal="true"
    aria-label={current.caption ?? current.label}
    tabindex={-1}
    class="fixed inset-0 z-50 flex flex-col bg-background/85 backdrop-blur-xs"
    onpointerdown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}
  >
    <header class="flex h-10 shrink-0 items-center justify-between gap-3 border-b bg-popover/95 px-4 text-xs">
      <div class="flex min-w-0 items-center gap-2">
        <span class="truncate font-medium text-foreground">{current.caption ?? current.label}</span>
        {#if multiple}
          <span class="rounded-sm bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground tabular-nums">
            {index + 1} / {items.length}
          </span>
        {/if}
      </div>
      <div class="flex shrink-0 items-center gap-3 text-2xs text-muted-foreground">
        {#if multiple}
          <span class="hidden items-center gap-1 sm:flex">
            <Kbd>h</Kbd><Kbd>l</Kbd>
            <Text text={copy("agents.lightbox.navigate")} />
          </span>
        {/if}
        <span class="hidden items-center gap-1 sm:flex">
          <Kbd>Esc</Kbd>
          <Text text={copy("agents.lightbox.close")} />
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          tabindex={-1}
          aria-label={plain(copy("agents.lightbox.close_label"))}
          onclick={onClose}
        >
          <Icon name="x" />
        </Button>
      </div>
    </header>

    <div
      class="relative flex min-h-0 flex-1 items-center justify-center p-6"
      role="presentation"
      onpointerdown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {#if multiple}
        <Button
          variant="floating"
          size="icon"
          tabindex={-1}
          aria-label={plain(copy("agents.lightbox.prev_label"))}
          class="absolute left-4 z-10"
          onclick={() => step(-1)}
        >
          <Icon name="chevron-left" />
        </Button>
      {/if}

      <img
        src={current.src}
        alt={current.caption ?? current.label}
        class="max-h-full max-w-full rounded-panel border bg-card object-contain shadow-2xl select-none"
      />

      {#if multiple}
        <Button
          variant="floating"
          size="icon"
          tabindex={-1}
          aria-label={plain(copy("agents.lightbox.next_label"))}
          class="absolute right-4 z-10"
          onclick={() => step(1)}
        >
          <Icon name="chevron-right" />
        </Button>
      {/if}
    </div>
  </div>
{/if}

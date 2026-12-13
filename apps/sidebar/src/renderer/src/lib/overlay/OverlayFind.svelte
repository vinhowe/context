<script lang="ts">
  // Layer 2 (#overlay) floating find-in-page pill positioned over the active browser pane's top-right
  // corner without resizing or reflowing the underlying WebContentsView.
  import { Button, FloatingSurface, Icon, cn, watch } from "@context/ui";
  import type { ContextOverlayEvent } from "$shared/context-overlay";
  import { onMount } from "svelte";
  import { copyPlain, draftPlaceholder } from "../copy";

  const {
    query,
    activeMatchOrdinal,
    matches,
    focusSeq,
    padLeft,
    padTop,
    width,
    onEvent,
  }: {
    query: string;
    activeMatchOrdinal: number;
    matches: number;
    focusSeq: number;
    padLeft: number;
    padTop: number;
    width: number;
    onEvent: (event: ContextOverlayEvent) => void;
  } = $props();

  let inputEl = $state<HTMLInputElement | null>(null);
  let localQuery = $state("");
  let lastEmittedQuery = "";
  let lastFocusSeq = -1;

  function focusAndSelect(): void {
    inputEl?.focus();
    inputEl?.select();
  }

  onMount(() => {
    localQuery = query;
    lastEmittedQuery = query;
    lastFocusSeq = focusSeq;
    if (inputEl && inputEl.value !== query) inputEl.value = query;
    focusAndSelect();
    const onWindowBlur = () => onEvent({ target: "find", type: "blur" });
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
    };
  });

  // Sync externally-pushed query changes (e.g. Cmd+E Use Selection for Find) without
  // clobbering in-flight local typing over async IPC.
  watch(
    () => query,
    (next) => {
      if (next === lastEmittedQuery) return;
      lastEmittedQuery = next;
      localQuery = next;
      if (inputEl && inputEl.value !== next) inputEl.value = next;
    },
  );

  watch(
    () => focusSeq,
    (seq) => {
      if (seq === lastFocusSeq) return;
      lastFocusSeq = seq;
      focusAndSelect();
    },
  );
</script>

<div class="fixed" style={`left: ${padLeft}px; top: ${padTop}px; width: ${width}px;`}>
  <FloatingSurface
    kind="popover"
    role="search"
    class="flex w-full items-center gap-1 p-1.5 select-none"
    onpointerdown={(e: PointerEvent) => e.stopPropagation()}
  >
    <input
      bind:this={inputEl}
      value={localQuery}
      type="text"
      aria-label={copyPlain("browser.find.placeholder")}
      placeholder={copyPlain("browser.find.placeholder")}
      class={cn(
        "h-7 min-w-0 flex-1 rounded-control border border-border bg-muted/40 px-2 text-xs text-foreground transition-colors outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background focus:ring-2 focus:ring-ring/30 dark:bg-input/30",
        draftPlaceholder("browser.find.placeholder"),
      )}
      oninput={(e) => {
        const text = e.currentTarget.value;
        localQuery = text;
        lastEmittedQuery = text;
        onEvent({ target: "find", type: "query", text });
      }}
      onkeydown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onEvent({ target: "find", type: "close" });
        } else if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          onEvent({ target: "find", type: "step", forward: !e.shiftKey });
        }
      }}
    />
    <span class="min-w-10 shrink-0 text-center text-2xs text-muted-foreground tabular-nums">
      {activeMatchOrdinal} / {matches}
    </span>
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={copyPlain("browser.find.previous")}
      class="shrink-0 text-muted-foreground"
      onclick={() => onEvent({ target: "find", type: "step", forward: false })}
    >
      <Icon name="chevron-up" class="size-3.5" />
    </Button>
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={copyPlain("browser.find.next")}
      class="shrink-0 text-muted-foreground"
      onclick={() => onEvent({ target: "find", type: "step", forward: true })}
    >
      <Icon name="chevron-down" class="size-3.5" />
    </Button>
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={copyPlain("browser.find.close")}
      class="shrink-0 text-muted-foreground"
      onclick={() => onEvent({ target: "find", type: "close" })}
    >
      <Icon name="x" class="size-3.5" />
    </Button>
  </FloatingSurface>
</div>

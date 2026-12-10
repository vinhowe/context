<script lang="ts" generics="T">
  import type { Snippet } from "svelte";

  import { FloatingSurface, Kbd, cn, watch } from "@context/ui";
  import { copy, type Text as Shown } from "../lib/copy";
  import type { EditorPopupController } from "../lib/editorPopup.svelte";
  import Text from "./Text.svelte";

  const {
    popup,
    ariaLabel,
    pickerKind,
    keyOf,
    labelOf,
    surfaceClass = "w-80 max-w-[calc(100vw-2rem)]",
    itemClass = "px-2 py-1",
    pickHint = "pick",
    loading = false,
    loadingText,
    emptyText,
    item,
  }: {
    popup: EditorPopupController<T>;
    ariaLabel: string;
    pickerKind: "issue-ref" | "app-mention" | "attachment-cite" | "file-mention" | "slash-command";
    keyOf: (entry: T) => string;
    labelOf?: ((entry: T) => string | undefined) | undefined;
    surfaceClass?: string | undefined;
    itemClass?: string | undefined;
    pickHint?: string | undefined;
    loading?: boolean | undefined;
    loadingText?: Shown | undefined;
    emptyText?: Shown | undefined;
    item: Snippet<[T]>;
  } = $props();

  let listEl: HTMLDivElement | undefined = $state();
  const pos = $derived(popup.position);
  const activeIndex = $derived(Math.min(popup.index, Math.max(0, popup.candidates.length - 1)));

  watch(
    () => activeIndex,
    () => {
      listEl?.querySelector<HTMLElement>("[aria-selected='true']")?.scrollIntoView({ block: "nearest" });
    },
  );
</script>

{#if popup.isOpen}
  <FloatingSurface
    kind="menu"
    role="listbox"
    aria-label={ariaLabel}
    data-issue-ref-picker={pickerKind === "issue-ref" ? "true" : undefined}
    data-app-mention-picker={pickerKind === "app-mention" ? "true" : undefined}
    data-attachment-cite-picker={pickerKind === "attachment-cite" ? "true" : undefined}
    data-file-mention-picker={pickerKind === "file-mention" ? "true" : undefined}
    data-slash-command-picker={pickerKind === "slash-command" ? "true" : undefined}
    style={`left: ${String(pos.left)}px; ${pos.above ? `bottom: ${String(pos.bottom ?? 0)}px;` : `top: ${String(pos.top)}px;`}`}
    class={cn("absolute z-30 text-xs", surfaceClass, pos.above ? "mb-1" : "mt-1")}
  >
    <div bind:this={listEl} class="max-h-56 overflow-y-auto">
      {#if popup.candidates.length > 0}
        {#each popup.candidates as entry, idx (keyOf(entry))}
          {@const key = keyOf(entry)}
          <button
            type="button"
            role="option"
            tabindex={-1}
            aria-selected={idx === activeIndex}
            aria-label={labelOf?.(entry)}
            data-issue-ref-option={pickerKind === "issue-ref" ? key : undefined}
            data-app-mention-option={pickerKind === "app-mention" ? key : undefined}
            data-attachment-cite-option={pickerKind === "attachment-cite" ? key : undefined}
            data-file-mention-option={pickerKind === "file-mention" ? key : undefined}
            data-slash-command-option={pickerKind === "slash-command" ? key : undefined}
            onpointerenter={() => (popup.index = idx)}
            onpointerdown={(event) => {
              event.preventDefault();
              popup.pick(entry);
            }}
            class={cn(
              "flex w-full items-center gap-2 rounded-control text-left transition-colors",
              itemClass,
              idx === activeIndex ? "bg-pod-hover text-foreground" : "text-foreground hover:bg-pod-hover",
            )}
          >
            {@render item(entry)}
          </button>
        {/each}
      {:else if loading && loadingText !== undefined}
        <p class="px-2 py-1.5 text-muted-foreground"><Text text={loadingText} /></p>
      {:else if emptyText !== undefined}
        <p class="px-2 py-1.5 text-muted-foreground"><Text text={emptyText} /></p>
      {/if}
    </div>
    <div
      class="mt-1 flex items-center justify-between gap-2 border-t border-pod-border px-2 pt-1 text-3xs text-muted-foreground"
    >
      <span class="flex items-center gap-1"><Kbd>Tab</Kbd> {pickHint}</span>
      <span class="flex items-center gap-1"><Kbd>Esc</Kbd> <Text text={copy("agents.picker.close")} /></span>
    </div>
  </FloatingSurface>
{/if}

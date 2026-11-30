<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { X } from "@lucide/svelte";
  import { tick } from "svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import { parsePdfPageRange } from "#lib/media/media-import-helpers";
  import type { PdfRangePromptState } from "#lib/media/media-import-ui";

  interface Props {
    prompt: PdfRangePromptState | null;
    onConfirm: (pages: number[]) => void;
    onCancel: () => void;
  }

  const p: Props = $props();

  const titleId = "pdf-range-dialog-title";
  const bodyId = "pdf-range-dialog-body";
  const copyStore = getCopyStore();
  const placeholderText = $derived(copyText(copyStore, "media.pdf_range_placeholder").text);
  const closeLabel = $derived(copyText(copyStore, "media.pdf_range_cancel").text);

  let rangeText = $state("1-10");
  let inputEl: HTMLInputElement | undefined = $state();
  let lastPrompt: PdfRangePromptState | null = null;

  const parsedPages = $derived(p.prompt ? parsePdfPageRange(rangeText, p.prompt.pageCount) : null);

  $effect(() => {
    const cur = p.prompt;
    if (cur === lastPrompt) return;
    lastPrompt = cur;
    if (!cur) return;
    rangeText = `1-${Math.min(10, cur.pageCount)}`;
    void tick().then(() => {
      inputEl?.focus();
      inputEl?.select();
    });
  });

  function handleSubmit(e: SubmitEvent): void {
    e.preventDefault();
    if (parsedPages) p.onConfirm(parsedPages);
  }

  function handleBackdropKeyDown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      p.onCancel();
    }
  }

  function handleWindowKeyDown(e: KeyboardEvent): void {
    if (!p.prompt) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      p.onCancel();
      return;
    }
    if (
      e.key === "Enter" &&
      !e.isComposing &&
      !(e.target instanceof HTMLButtonElement) &&
      !(e.target instanceof HTMLInputElement)
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (parsedPages) p.onConfirm(parsedPages);
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#if p.prompt}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="absolute inset-0 z-50 flex items-start justify-center overflow-y-auto bg-foreground/15 px-4 pt-[max(2.5rem,12vh,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur-[2px]"
    onpointerdown={(e) => {
      if (e.target === e.currentTarget) p.onCancel();
    }}
    onkeydown={handleBackdropKeyDown}
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      tabindex="-1"
      class="flex w-full max-w-md flex-col gap-3 rounded-[calc(var(--radius-control)+var(--inset-panel))] border border-border bg-surface/95 p-3 shadow-xl backdrop-blur-xl"
    >
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <h2 id={titleId} class="text-sm font-semibold text-foreground">
            <Copy id="media.pdf_range_title" />
          </h2>
          <p class="mt-0.5 truncate text-xs font-medium text-foreground/80">{p.prompt.fileName}</p>
          <p id={bodyId} class="mt-0.5 text-xs text-muted-foreground">
            <Copy id="media.pdf_range_body" params={{ count: p.prompt.pageCount }} />
          </p>
        </div>
        <Button size="icon" variant="ghost" aria-label={closeLabel} onclick={p.onCancel}>
          <X class="size-3.5" />
        </Button>
      </div>

      <form class="flex flex-col gap-2.5" onsubmit={handleSubmit}>
        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">
            <Copy id="media.pdf_range_label" />
          </span>
          <input
            bind:this={inputEl}
            bind:value={rangeText}
            type="text"
            placeholder={placeholderText}
            aria-invalid={parsedPages === null}
            class="h-8 w-full rounded-control border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-foreground/40 placeholder:text-muted-foreground"
          />
        </label>

        {#if parsedPages === null}
          <p role="alert" class="text-xs text-red-500">
            <Copy id="media.pdf_range_invalid" params={{ count: p.prompt.pageCount }} />
          </p>
        {/if}

        <div class="flex items-center justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" class="h-8 px-3 text-xs" onclick={p.onCancel}>
            <Copy id="media.pdf_range_cancel" />
          </Button>
          <Button type="submit" variant="default" disabled={parsedPages === null} class="h-8 px-3 text-xs">
            <Copy id="media.pdf_range_confirm" />
          </Button>
        </div>
      </form>
    </div>
  </div>
{/if}

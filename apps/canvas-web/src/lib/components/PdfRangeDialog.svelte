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
  let dialogEl: HTMLDialogElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();
  let lastPrompt: PdfRangePromptState | null = null;

  const parsedPages = $derived(p.prompt ? parsePdfPageRange(rangeText, p.prompt.pageCount) : null);

  $effect(() => {
    const el = dialogEl;
    if (!p.prompt || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });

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

  function handleCancel(e: Event): void {
    e.preventDefault();
    p.onCancel();
  }

  function handleNativeClose(): void {
    if (p.prompt) p.onCancel();
  }

  function handleBackdropPointerDown(e: PointerEvent): void {
    if (e.target === dialogEl) p.onCancel();
  }

  function handleDialogKeyDown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (
      e.key === "Enter" &&
      !e.isComposing &&
      !(e.target instanceof HTMLButtonElement) &&
      !(e.target instanceof HTMLInputElement)
    ) {
      e.preventDefault();
      if (parsedPages) p.onConfirm(parsedPages);
    }
  }
</script>

{#if p.prompt}
  <dialog
    bind:this={dialogEl}
    aria-labelledby={titleId}
    aria-describedby={bodyId}
    class="fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-start justify-center overflow-y-auto border-0 bg-transparent px-4 pt-[max(2.5rem,12vh,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-inherit open:flex backdrop:bg-foreground/15 backdrop:backdrop-blur-[2px]"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={handleDialogKeyDown}
  >
    <div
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
  </dialog>
{/if}

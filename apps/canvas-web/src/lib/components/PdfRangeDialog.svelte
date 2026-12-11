<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { tick } from "svelte";
  import CanvasModalDialog from "#lib/components/CanvasModalDialog.svelte";
  import { Button } from "@context/ui";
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

  function handleDialogKeyDown(e: KeyboardEvent): void {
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

<CanvasModalDialog
  open={Boolean(p.prompt)}
  placement="palette"
  ariaLabelledby={titleId}
  ariaDescribedby={bodyId}
  titleCopyId="media.pdf_range_title"
  {titleId}
  {closeLabel}
  onClose={p.onCancel}
  onKeyDown={handleDialogKeyDown}
>
  {#snippet headerMeta()}
    {#if p.prompt}
      <p class="mt-0.5 truncate text-xs font-medium text-foreground/80">{p.prompt.fileName}</p>
      <p id={bodyId} class="mt-0.5 text-xs text-muted-foreground">
        <Copy id="media.pdf_range_body" params={{ count: p.prompt.pageCount }} />
      </p>
    {/if}
  {/snippet}

  {#if p.prompt}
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
        <p role="alert" class="text-xs text-destructive">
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
  {/if}
</CanvasModalDialog>

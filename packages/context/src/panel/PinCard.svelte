<script lang="ts">
  // A pin as the sidebar's pinned strip shows it (PinnedStrip.svelte): a raised card, its pin in
  // its stance's color (amber when due), up to four lines of it formatted as the log does, its
  // term at the right, and the thread it's pinned in (none: overall) under it.
  import { stanceOf, titleOf, type Model } from "$shared/model";
  import type { Pin as PinFact } from "$shared/pins";
  import { renderMarkdown } from "$lib/md";
  import { termOf } from "$lib/pinview";
  import { pinBorder, STANCE_ICON } from "$lib/stance";
  import Pin from "@lucide/svelte/icons/pin";

  const { m, pin, today }: { m: Model; pin: PinFact; today: string } = $props();
  const entry = $derived(m.get(pin.entry));
  const stance = $derived(entry && stanceOf(entry));
  const term = $derived(termOf(m, pin, today));
  const where = $derived(pin.thread ? titleOf(m.get(pin.thread)) : "Overall");
</script>

<div
  class="flex min-w-0 items-start gap-1.5 rounded-md bg-card px-1.5 py-1 text-left shadow-sm dark:bg-white/[0.07] {pinBorder(
    stance,
  )}"
>
  <Pin
    class="mt-[0.2rem] size-3 shrink-0 {term.warn
      ? 'text-amber-600 dark:text-amber-400'
      : stance
        ? STANCE_ICON[stance]
        : 'text-muted-foreground'}"
  />
  <div class="min-w-0 flex-1">
    <div class="prose-entry line-clamp-4 min-w-0 text-foreground/90">
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in md.ts -->
      {@html renderMarkdown(entry?.text ?? "")}
    </div>
    <span class="mt-0.5 inline-block max-w-40 truncate rounded-sm bg-muted px-1 text-[0.625rem] text-foreground/80"
      >{where}</span
    >
  </div>
  <span
    class="mt-px shrink-0 text-[0.625rem] tabular-nums {term.warn
      ? 'text-amber-600 dark:text-amber-400'
      : 'text-muted-foreground/70'}">{term.text}</span
  >
</div>

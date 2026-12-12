<script lang="ts">
  // Answering a challenge (challenge.ts), under its row: X on it, or its notification clicked. How
  // it went, and ↵; then whether it went as predicted, y, p or n (↵: just the words). It's the
  // day's answer, the line done, and the reminder answered: one undo. Esc puts it away.
  import { untrack } from "svelte";
  import { Copy } from "@context/dev-review";
  import { afterFocusLoss } from "@context/ui";
  import { answerDrafts } from "$shared/daythreads";
  import type { Matched } from "$shared/events";
  import type { Id } from "$shared/model";
  import { copyPlain, draftPlaceholder } from "./copy";
  import { perform } from "./history";
  import { store } from "./store.svelte";
  import { flash, focusRoot, ui } from "./ui.svelte";
  import { used } from "./usage";

  const { entry, day }: { entry: Id; day: string } = $props();

  const MATCHED: Record<string, Matched> = { y: "yes", p: "partly", n: "no" };

  // (Today's words so far, if it's been answered: the line starts from them.)
  let words = $state(untrack(() => store.model.reports.on(entry, day)?.words ?? ""));
  /** The words are said: now whether it matched. */
  let asking = $state(false);

  const focusIn = (el: HTMLInputElement) => {
    el.focus();
  };

  function done(): void {
    ui.answering = null;
    focusRoot();
  }

  async function answer(matched?: Matched): Promise<void> {
    used("challenge.answer");
    done();
    await perform(
      "answer",
      answerDrafts(store.model, { entry, day, words: words.trim(), ...(matched ? { matched } : {}) }),
    );
    flash(
      matched
        ? copyPlain(
            "sidebar.answer.flashed",
            { matched: copyPlain("sidebar.answer.match", undefined, matched) },
            "matched",
          )
        : copyPlain("sidebar.answer.flashed", undefined, "plain"),
    );
  }

  /** The words: ↵ goes on to whether it matched. */
  function wordsKey(e: KeyboardEvent): boolean {
    if (e.key !== "Enter") return false;
    asking = !!words.trim();
    return true;
  }

  /** Whether it matched: y, p or n, or ↵ for just the words; ⌫ goes back to the words. */
  function matchedKey(e: KeyboardEvent): boolean {
    const m = MATCHED[e.key];
    if (e.key === "Backspace") asking = false;
    else if (e.key === "Enter" || m) void answer(m);
    return true;
  }

  function key(e: KeyboardEvent): void {
    if (e.key === "Escape") done();
    else if (!(asking ? matchedKey(e) : wordsKey(e))) return;
    e.preventDefault();
    e.stopPropagation();
  }
</script>

<div class="mt-0.5 flex min-w-0 flex-col gap-0.5 text-body">
  <input
    use:focusIn
    bind:value={words}
    readonly={asking}
    class="min-w-0 rounded-sm border border-border bg-transparent px-1 py-0.5 font-prose text-foreground outline-none placeholder:text-muted-foreground/70 {draftPlaceholder(
      'sidebar.answer.placeholder',
    )}"
    placeholder={copyPlain("sidebar.answer.placeholder")}
    onkeydown={key}
    onblur={(e) => {
      afterFocusLoss(e.currentTarget, e, () => {
        if (ui.answering === entry) ui.answering = null;
      });
    }}
  />
  {#if asking}
    <div class="flex flex-wrap items-center gap-1.5 text-3xs text-muted-foreground">
      <Copy id="sidebar.answer.prompt" />
      {#each Object.entries(MATCHED) as [k, m] (k)}
        <button
          type="button"
          class="rounded-sm bg-muted px-1 text-foreground/80 hover:bg-accent"
          onmousedown={(e) => {
            e.preventDefault();
            void answer(m);
          }}
        >
          <span class="font-sans">{k}</span>
          <Copy id="sidebar.answer.match" variant={m} />
        </button>
      {/each}
      <span><Copy id="sidebar.answer.just_words" params={{ key: "↵" }} /></span>
    </div>
  {/if}
</div>

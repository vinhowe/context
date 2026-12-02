<script lang="ts">
  import ArrowDown from "@lucide/svelte/icons/arrow-down";
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import Check from "@lucide/svelte/icons/check";
  import Search from "@lucide/svelte/icons/search";

  import { Kbd, cn } from "@context/ui";
  import { nav } from "../keys/nav.svelte";
  import type { Picker } from "../keys/picker";
  import { copy, draftAt, plain, type Text as Shown } from "../lib/copy";
  import Text from "./Text.svelte";

  const { picker }: { picker: Picker } = $props();
  const matches = $derived(nav.pickerMatches());
  const index = $derived(nav.pickerIndex());
  /** A folder browser rather than a fixed list. */
  const browsing = $derived(picker.source?.complete !== undefined);
  const hints = $derived([
    ...(browsing
      ? [
          { key: "Tab", does: copy("agents.picker.complete") },
          { key: "Enter", does: copy("agents.picker.open_or_add") },
        ]
      : [{ key: "Enter", does: copy("agents.picker.pick") }]),
    { key: "Ctrl+U", does: copy("agents.picker.clear") },
    { key: "Esc", does: copy("agents.picker.close") },
  ]);

  let list: HTMLElement;

  // Keep the highlighted row in view as the reader moves.
  $effect(() => {
    list.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  });

  /** The label split into runs: matched characters, and draft copy (its own type). */
  function runs(label: Shown, positions: readonly number[]) {
    const marked = new Set(positions);
    const draft = draftAt(label);
    const out: { text: string; hit: boolean; draft: boolean }[] = [];
    // By UTF-16 unit, as the fuzzy positions and the draft marks count.
    const text = plain(label);
    for (let at = 0; at < text.length; at++) {
      const char = text.charAt(at);
      const hit = marked.has(at);
      const last = out.at(-1);
      if (last?.hit === hit && last.draft === draft[at]) last.text += char;
      else out.push({ text: char, hit, draft: draft[at] ?? false });
    }
    return out;
  }
</script>

<div
  class="fixed inset-0 z-50 flex justify-center bg-background/50 pt-[18vh]"
  role="presentation"
  data-shell-overlay
  onpointerdown={(event) => {
    if (event.target === event.currentTarget) nav.closePicker();
  }}
>
  <div
    class="flex h-fit max-h-[60vh] w-[min(34rem,92vw)] flex-col overflow-hidden rounded-popover border bg-popover text-popover-foreground shadow-xl"
    role="listbox"
    aria-label={plain(picker.title)}
  >
    <div class="flex h-10 shrink-0 items-center gap-2 border-b px-3">
      <Search class="size-3.5 text-muted-foreground" />
      <span class="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase">
        <Text text={picker.title} />
      </span>
      <span class="flex min-w-0 flex-1 items-center text-xs" data-picker-query>
        <span class="truncate whitespace-pre">
          {picker.secret ? "•".repeat(picker.query.length) : picker.query}
        </span><span class="h-3.5 w-1.5 shrink-0 animate-pulse motion-reduce:animate-none bg-foreground"></span>
        {#if picker.query === "" && !picker.secret}
          <span class="pl-1.5 text-muted-foreground"><Text text={copy("agents.picker.type_to_filter")} /></span>
        {/if}
      </span>
      {#if !picker.source}
        <span class="text-[0.625rem] text-muted-foreground tabular-nums">
          {matches.length}/{picker.items.length}
        </span>
      {/if}
    </div>
    <div class="min-h-0 overflow-y-auto py-1" bind:this={list}>
      {#each matches as match, at (`${match.item.value}#${at}`)}
        <button
          type="button"
          class={cn(
            "flex h-7 w-full items-center gap-2 border-l-2 border-transparent px-3 text-left text-xs",
            at === index && "border-l-primary bg-muted",
          )}
          role="option"
          aria-selected={at === index}
          tabindex="-1"
          data-index={at}
          data-picker-item={match.item.value}
          onpointermove={() => nav.pickerHover(at)}
          onclick={() => {
            nav.pickerHover(at);
            nav.pickerKey("<CR>", false);
          }}
        >
          <span class="flex w-3.5 shrink-0 justify-center">
            {#if match.item.value === picker.current}<Check class="size-3.5" />{/if}
          </span>
          <span class="truncate">
            {#each runs(match.item.label, match.positions) as run, runIndex (runIndex)}
              <span
                class={cn(
                  run.hit && "font-semibold text-foreground underline underline-offset-2",
                  run.draft && "copy-draft",
                )}
              >
                {run.text}
              </span>
            {/each}
          </span>
          {#if match.item.detail}
            <span class="ml-auto truncate pl-3 text-[0.6875rem] text-muted-foreground">
              <Text text={match.item.detail} />
            </span>
          {/if}
        </button>
      {:else}
        <p class="px-3 py-2 text-muted-foreground">
          <Text
            text={picker.source?.empty?.(picker.query) ?? copy("agents.picker.no_match", { query: picker.query })}
          />
        </p>
      {/each}
    </div>
    <div class="flex h-7 shrink-0 items-center gap-3 border-t px-3 text-[0.625rem] text-muted-foreground">
      <span class="flex items-center gap-1">
        <Kbd><ArrowUp /></Kbd><Kbd><ArrowDown /></Kbd><Text text={copy("agents.picker.or")} /><Kbd>Ctrl+N</Kbd><Kbd>
          Ctrl+P
        </Kbd>
      </span>
      {#each hints as hint (hint.key)}
        <span class="flex items-center gap-1"><Kbd>{hint.key}</Kbd><Text text={hint.does} /></span>
      {/each}
    </div>
  </div>
</div>

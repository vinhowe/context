<script lang="ts">
  import { Icon, Kbd, cn } from "@context/ui";
  import { nav } from "../keys/nav.svelte";
  import type { Picker } from "../keys/picker";
  import { copy, draftAt, plain } from "../lib/copy";
  import { highlightRuns } from "../lib/palette-provider";
  import PaletteDialog from "./PaletteDialog.svelte";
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
</script>

<PaletteDialog
  selectedIndex={index}
  role="presentation"
  data-key-scope="overlay"
  listRole={undefined}
  surfaceRole="listbox"
  surfaceAriaLabel={plain(picker.title)}
  onClose={() => nav.closePicker()}
>
  {#snippet header()}
    <Icon name="search" class="size-3.5 text-muted-foreground" />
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
      <span class="text-[0.625rem] text-muted-foreground tabular-nums">{matches.length}/{picker.items.length}</span>
    {/if}
  {/snippet}

  {#each matches as match, at (`${match.item.value}#${at}`)}
    <button
      type="button"
      class={cn(
        "flex h-7 w-full items-center gap-2 rounded-control px-2.5 text-left text-xs transition-colors hover:bg-pod-hover",
        at === index && "bg-pod-hover",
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
        {#if match.item.value === picker.current}<Icon name="check" class="size-3.5" />{/if}
      </span>
      <span class="truncate">
        {#each highlightRuns(plain(match.item.label), match.positions, draftAt(match.item.label)) as run, runIndex (runIndex)}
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
      <Text text={picker.source?.empty?.(picker.query) ?? copy("agents.picker.no_match", { query: picker.query })} />
    </p>
  {/each}

  {#snippet footer()}
    <span class="flex items-center gap-1">
      <Kbd><Icon name="arrow-up" /></Kbd><Kbd><Icon name="arrow-down" /></Kbd><Text
        text={copy("agents.picker.or")}
      /><Kbd>Ctrl+N</Kbd><Kbd>Ctrl+P</Kbd>
    </span>
    {#each hints as hint (hint.key)}
      <span class="flex items-center gap-1"><Kbd>{hint.key}</Kbd><Text text={hint.does} /></span>
    {/each}
  {/snippet}
</PaletteDialog>

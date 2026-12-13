<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  // Cross-post group header: names the other threads a contiguous run of sibling rows is filed
  // into. Rendered as a first-class selectable/foldable GroupLine in Outline.svelte (za, h/zc,
  // l/zo, click to fold; ↵ or clicking a name to jump), and as an unsaved preview in NewRow.svelte
  // when `#thread` doesn't match an enclosing GroupLine.
  import type { Id } from "$shared/model";
  import { copyPlain } from "./copy";
  import type { CrossPost } from "./crossposts";
  import GutterMark from "./GutterMark.svelte";
  import GutterRow from "./GutterRow.svelte";
  import LineMark from "./LineMark.svelte";
  import { nameFontOf } from "./namefont";
  import PathLabel from "./PathLabel.svelte";
  import { used } from "./usage";

  const {
    threads,
    depth = 0,
    selected = false,
    focused = false,
    folded = false,
    count = 0,
    privateGroup = false,
    onselect,
    ontoggle,
    onjump,
  }: {
    threads: readonly CrossPost[];
    depth?: number;
    selected?: boolean;
    focused?: boolean;
    folded?: boolean;
    count?: number;
    privateGroup?: boolean;
    onselect?: () => void;
    ontoggle?: () => void;
    onjump?: (thread: Id) => void;
  } = $props();

  const isPrivate = $derived(privateGroup || threads.some((t) => t.private));
  const firstFont = $derived(isPrivate ? "font-sans" : threads[0] ? nameFontOf(threads[0].id) : "font-sans");
  const selectable = $derived(!!onselect);
  const toggle = (): void => {
    onselect?.();
    ontoggle?.();
  };
</script>

{#snippet markIcon()}
  {#if isPrivate}
    <span
      class="block shrink-0 rounded-full border-[1.5px] bg-transparent transition-colors {selected || !folded
        ? 'size-[6.5px] border-foreground'
        : 'size-[6px] border-muted-foreground/70'}"
    ></span>
  {:else}
    <Icon name="repeat" class="size-3 shrink-0" strokeWidth={2} />
  {/if}
{/snippet}

{#snippet inner()}
  <GutterRow {depth}>
    {#snippet mark()}
      {#if selectable}
        <button
          type="button"
          class="flex items-center justify-center hover:text-foreground"
          aria-label={folded ? "Expand group" : "Collapse group"}
          onclick={toggle}
        >
          <GutterMark font={firstFont} ariaHidden>
            {@render markIcon()}
          </GutterMark>
        </button>
      {:else}
        <GutterMark font={firstFont} ariaHidden>
          {@render markIcon()}
        </GutterMark>
      {/if}
    {/snippet}
    <div class="flex min-w-0 flex-wrap items-baseline gap-x-1 gap-y-0.5">
      {#each threads as t, i (t.id)}
        {@const peekToggleOnly = isPrivate && folded && selectable}
        <span class="inline-flex min-w-0 max-w-44 items-baseline">
          {#if peekToggleOnly}
            <button
              type="button"
              class="min-w-0 max-w-full font-sans font-medium transition-colors hover:text-foreground"
              onclick={(e) => {
                e.stopPropagation();
                toggle();
              }}
            >
              <PathLabel trail={t.trail} leaf={t.leaf ?? t.title} />
            </button>
          {:else if onjump}
            <Tooltip
              label={copyPlain("sidebar.entry.in_thread_title", { title: t.title }, "filed")}
              side="top"
              class="min-w-0"
            >
              <button
                type="button"
                class="min-w-0 max-w-full font-medium transition-colors {t.private
                  ? 'font-sans'
                  : nameFontOf(
                      t.id,
                    )} decoration-muted-foreground/50 underline-offset-2 hover:text-foreground hover:underline"
                aria-label={copyPlain("sidebar.entry.in_thread_title", { title: t.title }, "filed")}
                onclick={(e) => {
                  e.stopPropagation();
                  used("click.also-in", "click");
                  onjump(t.id);
                }}
              >
                <PathLabel trail={t.trail} leaf={t.leaf ?? t.title} tooltip={false} />
              </button>
            </Tooltip>
          {:else}
            <span class="min-w-0 max-w-full font-medium {t.private ? 'font-sans' : nameFontOf(t.id)}">
              <PathLabel trail={t.trail} leaf={t.leaf ?? t.title} />
            </span>
          {/if}{#if i < threads.length - 1}<span class="text-muted-foreground/50">,</span>{/if}
        </span>
      {/each}
      {#if selectable}
        <button
          type="button"
          class="inline-flex min-w-4 flex-1 items-center gap-0.5 self-stretch text-left font-sans font-normal tabular-nums text-muted-foreground/70 hover:text-foreground"
          onclick={toggle}
        >
          {#if folded && count > 0}{count}<Icon name="chevron-right" class="size-3" />{/if}
        </button>
      {/if}
    </div>
  </GutterRow>
{/snippet}

{#if threads.length}
  {#if selectable}
    <LineMark {selected} {focused} entry="group" class="mt-1.5 py-0.5">
      <div
        data-cross-posts
        class="flex items-start gap-1 text-2xs {selected ? 'text-foreground/85' : 'text-muted-foreground'}"
      >
        {@render inner()}
      </div>
    </LineMark>
  {:else}
    <div
      data-cross-posts
      class="mt-1.5 flex items-start gap-1 py-0.5 pr-1.5 pl-0.5 text-2xs {selected
        ? 'text-foreground/75'
        : 'text-muted-foreground'}"
    >
      {@render inner()}
    </div>
  {/if}
{/if}

<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  // The / filter, at the top of the log: while it's typed, its line (FilterLine.svelte, filtering
  // as it's typed); while one is on, what it is, where it looks and how much it shows, a click to
  // change it and × to clear it. Nothing when there's no filter here.
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";
  import { clearFilter, startFilter } from "./filters.svelte";
  import { thisPane } from "./panes.svelte";
  import { tally } from "./tally";
  import { closeOverlay, focusRoot, ui } from "./ui.svelte";
  import FilterLine from "./FilterLine.svelte";

  const { view, outline } = thisPane();

  const typing = $derived(ui.overlay?.kind === "filter" ? ui.overlay : undefined);
  const a = $derived(outline.applied);
  const deep = $derived(typing?.deep ?? a?.deep ?? true);
  const scopeTitle = $derived(view.head?.title);
  const scopeVariant = $derived(
    scopeTitle === undefined ? (deep ? "everywhere" : "no_thread") : deep ? "inside" : "only",
  );
</script>

{#if typing ?? a}
  <div
    class="mx-2 mt-1 flex min-h-7 shrink-0 items-center gap-1.5 rounded-pod-control border border-pod-border bg-surface/85 px-2 text-muted-foreground {typing
      ? 'ring-1 ring-ring/40'
      : ''}"
  >
    <Icon name="search" class="size-3 shrink-0" />
    {#if typing}
      {#key typing}<FilterLine place={typing.place} deep={typing.deep} />{/key}
    {:else if a}
      <Tooltip label={copyPlain("sidebar.filter.edit_title")} side="bottom" class="min-w-0 flex-1">
        <button
          type="button"
          class="min-w-0 flex-1 truncate text-left text-foreground/90 hover:text-foreground"
          aria-label={copyPlain("sidebar.filter.edit_title")}
          use:tally={"filter.edit"}
          onclick={() => startFilter(a.deep)}
        >
          {a.line}
        </button>
      </Tooltip>
    {/if}
    <span class="max-w-[40%] shrink truncate text-2xs">
      <Copy
        id="sidebar.filter.scope"
        variant={scopeVariant}
        params={scopeTitle !== undefined ? { title: scopeTitle } : undefined}
      />
    </span>
    {#if a}
      <span class="shrink-0 text-2xs whitespace-nowrap tabular-nums">
        <Copy id="sidebar.filter.count" params={{ shown: outline.shownCount, total: outline.scopeCount }} />
      </span>
      <Tooltip label={copyPlain("sidebar.filter.clear_title")} side="bottom" align="end">
        <button
          type="button"
          class="shrink-0 rounded-sm p-0.5 hover:bg-accent hover:text-foreground"
          aria-label={copyPlain("sidebar.filter.clear_title")}
          onmousedown={(e) => {
            e.preventDefault();
            clearFilter(a.place);
            if (typing) closeOverlay();
            focusRoot();
          }}
        >
          <Icon name="x" class="size-3" />
        </button>
      </Tooltip>
    {/if}
  </div>
{/if}

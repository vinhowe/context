<script lang="ts">
  import { Button, FloatingBar, Icon, Separator, Tooltip, type IconName } from "@context/ui";
  // Top floating Island Pods matching Canvas's 38px FloatingBar grammar (`p-1` + `h-7` controls +
  // 1px border, `10 + 4 = 14px` concentric squircle). Secondary context (parent breadcrumbs,
  // private/order/plan badges, section chips) sits quietly beneath on the Tier 0 plane.
  import { Copy } from "@context/dev-review";
  import contextLogoUrl from "../assets/context-logo.webp";
  import { openContext } from "./context-window.svelte";
  import { copyPlain } from "./copy";
  import { nameFontOf } from "./namefont";
  import { bufferName } from "$shared/buffers";
  import { dayTitle } from "./plantext";
  import { openSection, sectionCounts } from "./outline-commands";
  import { hasKeys, panes, thisPane } from "./panes.svelte";
  import { folds } from "./sections.svelte";
  import { syncTitle } from "./status";
  import { tally } from "./tally";
  import { used } from "./usage";
  import { switchTo, toggleThreads, toggleThreadSort } from "./view.svelte";
  import Keys from "./Keys.svelte";
  import PinnedStrip from "./PinnedStrip.svelte";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { openSwitcher } from "./pickers";
  import { ui } from "./ui.svelte";
  import HeaderTitle from "./HeaderTitle.svelte";

  const pane = thisPane();
  const { view, outline } = pane;
  const chips = $derived(sectionCounts(outline.allRows, outline.folding.counts));
  /** Several panes: a pane without the keyboard has its name dimmed. */
  const many = $derived(panes.list.length > 1);
  const here = $derived(hasKeys(pane));
  const primaryPane = $derived(pane === panes.list[0]);

  const threadCount = $derived(view.topThreads.length);
  const pinsTotal = $derived(view.pinGroups.reduce((sum, g) => sum + g.entries.length, 0));
  /** Its name: one said, a period's (quiet), or none (its text says what it is). */
  const name = $derived.by(() => {
    track(store.rev);
    const c = view.current;
    return c?.title ? { text: c.title, derived: store.model.buffers.has(c.id) } : null;
  });
  /** The thread on screen is in your order (threadorder.ts), not as written. */
  const ordered = $derived.by(() => {
    track(store.rev);
    return !!view.current && !!store.model.orders.of(view.current.id);
  });
  const hasThreadBadges = $derived(
    !!view.head && (view.head.state === "resolved" || view.secret || ordered || !!view.chip),
  );
  const sync = $derived(store.sync);
  const syncDotClass = $derived(
    sync.state === "online"
      ? "bg-success"
      : sync.state === "connecting"
        ? "bg-warning animate-pulse motion-reduce:animate-none"
        : "bg-warning",
  );
</script>

{#snippet viewName(label: string, icon: IconName = "layers", count?: number, detail?: string)}
  <Tooltip label={copyPlain("sidebar.view.title")} side="bottom" align="start">
    <h1 class="ui-trim flex shrink-0 items-center gap-1.5 text-xs font-medium text-foreground">
      <Icon name={icon} class="size-3.5 shrink-0 text-muted-foreground" />
      <span><Copy id={label} /></span>
    </h1>
  </Tooltip>
  {#if count !== undefined}
    <span class="ui-trim shrink-0 font-sans text-3xs tabular-nums text-muted-foreground">{count}</span>
  {:else if detail}
    <span class="ui-trim min-w-0 truncate font-sans text-3xs text-muted-foreground">{detail}</span>
  {/if}
{/snippet}

{#snippet sectionChips()}
  <div class="mt-1.5 flex h-5 items-center gap-1 overflow-x-auto overflow-y-hidden text-3xs [scrollbar-width:none]">
    {#each chips as c (c.s)}
      {@const chipLabel = copyPlain("sidebar.section_chip.title", undefined, folds.has(c.s) ? "folded" : "open")}
      <Tooltip label={chipLabel} side="bottom">
        <button
          type="button"
          aria-label={chipLabel}
          class="flex h-5 shrink-0 items-center gap-1 rounded-control px-1.5 whitespace-nowrap hover:bg-muted hover:text-foreground {folds.has(
            c.s,
          )
            ? 'bg-muted/40 text-muted-foreground/70'
            : 'bg-muted/80 text-muted-foreground'}"
          onclick={() => {
            used("section.chip", "click");
            void openSection(c.s);
          }}
        >
          <Copy id="sidebar.section.{c.s}" /><span class="font-sans tabular-nums text-foreground/60">{c.n}</span>
        </button>
      </Tooltip>
    {/each}
  </div>
{/snippet}

<header class="shrink-0 px-2 pt-2 pb-1">
  <div class="flex min-w-0 items-center justify-between gap-2">
    <!-- Left anchor: sculptural Context mark (opens main window) + 38px FloatingBar pod -->
    <div class="flex min-w-0 shrink items-center gap-2">
      {#if primaryPane && !ui.inContextWindow}
        <Tooltip label={copyPlain("sidebar.mode.agents_title")} shortcut="ga" side="bottom" align="start">
          <button
            type="button"
            aria-label={copyPlain("sidebar.mode.agents_title")}
            tabindex={-1}
            class="context-anchor inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-pod transition-transform duration-150 hover:scale-105 active:scale-95"
            onclick={() => {
              used("agents.view", "click");
              openContext();
            }}
          >
            <img src={contextLogoUrl} alt="" aria-hidden="true" draggable="false" class="context-mark size-8" />
          </button>
        </Tooltip>
      {/if}
      <FloatingBar class="min-w-0 shrink gap-0.5">
        <div class="flex h-7 min-w-0 items-center gap-1.5 rounded-pod-control pr-1 pl-1.5">
          {#if view.head && view.current}
            <Icon name="layers" class="size-3.5 shrink-0 text-muted-foreground" />
            {#key view.current.id}
              <HeaderTitle entry={view.current} {name} dim={many && !here} />
            {/key}
          {:else if view.pins}
            {@render viewName("sidebar.view.pins", "pin", pinsTotal || undefined)}
          {:else if view.threadsView}
            {@render viewName("sidebar.view.threads", "layers", threadCount || undefined)}
          {:else if view.over === "log"}
            {@render viewName("sidebar.view.log", "clock", undefined, dayTitle(view.date, view.today))}
          {:else if view.atGlance}
            {@render viewName("sidebar.view.glance", "layout-grid")}
          {:else}
            <Icon name="layers" class="size-3.5 shrink-0 text-muted-foreground" />
            <h1
              class="ui-trim min-w-0 truncate font-sans text-xs font-medium {many && !here
                ? 'text-muted-foreground'
                : 'text-foreground'}"
            >
              {bufferName(view.span, view.date)}
            </h1>
          {/if}
        </div>

        {#if primaryPane && sync.state !== "off"}
          <Tooltip label={syncTitle(sync, ui.now)} side="bottom" align="start">
            <span
              role="status"
              aria-label={syncTitle(sync, ui.now)}
              data-pending={sync.pending || undefined}
              data-offline={sync.state === "offline" || undefined}
              class="inline-flex h-7 shrink-0 items-center justify-center gap-1 pr-1.5 pl-0.5"
            >
              <span class="size-1.5 rounded-full {syncDotClass}"></span>
              {#if sync.pending && sync.state !== "online"}
                <span class="font-sans text-3xs tabular-nums text-warning">{sync.pending}</span>
              {/if}
            </span>
          </Tooltip>
        {/if}
      </FloatingBar>
    </div>

    <!-- Right 38px FloatingBar pod: threads sort toggle or unfiled inbox count + quick switcher -->
    {#if primaryPane || view.threadsView}
      <FloatingBar class="shrink-0 gap-0.5">
        {#if view.threadsView}
          <Tooltip
            label={copyPlain("sidebar.threads.sort_title", undefined, view.threadSort)}
            shortcut="gs"
            side="bottom"
            align="end"
          >
            <Button
              variant="ghost"
              size="default"
              aria-label={copyPlain("sidebar.threads.sort_title", undefined, view.threadSort)}
              aria-pressed={view.threadSort === "largest"}
              tabindex={-1}
              class="gap-1 {view.threadSort === 'largest'
                ? 'text-foreground'
                : 'text-muted-foreground hover:text-foreground'}"
              onclick={() => {
                used("threads.sort", "click");
                toggleThreadSort(view);
              }}
            >
              <Icon name="arrow-up-down" class="size-3.5 shrink-0" />
              <span><Copy id="sidebar.threads.sort" variant={view.threadSort} /></span>
            </Button>
          </Tooltip>
          {#if primaryPane}<Separator orientation="vertical" class="mx-0.5 h-4" />{/if}
        {:else if primaryPane && view.unfiledCount}
          <Tooltip
            label={copyPlain("sidebar.mode.unfiled", { count: view.unfiledCount })}
            shortcut="gt"
            side="bottom"
            align="end"
          >
            <Button
              variant="ghost"
              size="default"
              aria-label={copyPlain("sidebar.mode.unfiled", { count: view.unfiledCount })}
              tabindex={-1}
              class="gap-1 text-muted-foreground tabular-nums hover:text-foreground"
              onclick={() => {
                used("threads.view", "click");
                toggleThreads();
              }}
            >
              <Icon name="inbox" class="size-3.5 shrink-0" />
              <span>{view.unfiledCount}</span>
            </Button>
          </Tooltip>
          <Separator orientation="vertical" class="mx-0.5 h-4" />
        {/if}
        {#if primaryPane}
          <Tooltip label={copyPlain("sidebar.header.find_title")} shortcut="Space" side="bottom" align="end">
            <Button
              variant="ghost"
              size="icon"
              aria-label={copyPlain("sidebar.header.find_title")}
              tabindex={-1}
              onclick={() => openSwitcher({ purpose: "go" })}
            >
              <Icon name="search" class="size-3.5" />
            </Button>
          </Tooltip>
        {/if}
      </FloatingBar>
    {/if}
  </div>

  {#if view.parents.length}
    <div
      class="mt-1.5 flex min-w-0 items-center gap-1 px-0.5 text-3xs text-muted-foreground {view.parents.length > 1
        ? 'flex-wrap'
        : 'flex-nowrap'}"
    >
      <span class="shrink-0 text-muted-foreground/70"><Copy id="sidebar.header.in" /></span>
      {#each view.parents as p (p.id)}
        <button
          type="button"
          class="min-w-0 truncate rounded-sm bg-muted/60 px-1 {nameFontOf(
            p.id,
          )} hover:bg-muted hover:text-foreground {view.parents.length > 1 ? 'max-w-[calc(100%-3rem)]' : ''}"
          use:tally={"click.parent"}
          onclick={() => switchTo(p.id)}
        >
          {p.title}
        </button>
      {/each}
      <Keys keys="_" class="h-3.5 shrink-0" />
    </div>
  {/if}

  {#if hasThreadBadges && view.head}
    <div class="mt-1 flex flex-wrap items-center gap-1 px-0.5 text-3xs text-muted-foreground">
      {#if view.head.state === "resolved"}
        <span class="rounded-sm bg-muted px-1">
          <Copy id="sidebar.header.resolved" variant={view.head.outcome === "done" ? "done" : "let_go"} />
        </span>
      {/if}
      {#if view.secret}
        <Tooltip label={copyPlain("sidebar.header.private_title")} side="bottom" align="start">
          <span class="flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 text-muted-foreground">
            <Icon name="eye-off" class="size-3" /><Copy id="sidebar.header.private" />
          </span>
        </Tooltip>
      {/if}
      {#if ordered}
        <Tooltip label={copyPlain("sidebar.header.your_order_title")} side="bottom" align="start">
          <span
            class="flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 whitespace-nowrap text-muted-foreground"
          >
            <Icon name="arrow-up-down" class="size-3" /><Copy id="sidebar.header.your_order" />
          </span>
        </Tooltip>
      {/if}
      {#if view.chip}
        <span
          class="flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 whitespace-nowrap tabular-nums {view.chip
            .warn
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-muted-foreground'}"
        >
          {view.chip.text}
        </span>
      {/if}
    </div>
  {/if}

  {#if view.over}{@render sectionChips()}{/if}
</header>

<PinnedStrip />

<style>
  .context-mark {
    filter: invert(0.88) contrast(1.35) drop-shadow(0 1.5px 2.5px oklch(0 0 0 / 0.16));
  }

  @media (prefers-color-scheme: dark) {
    .context-mark {
      filter: contrast(1.08) drop-shadow(0 2px 3.5px oklch(0 0 0 / 0.45));
    }
  }

  :global(.dark) .context-mark {
    filter: contrast(1.08) drop-shadow(0 2px 3.5px oklch(0 0 0 / 0.45));
  }
</style>

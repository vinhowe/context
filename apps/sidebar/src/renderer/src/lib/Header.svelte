<script lang="ts">
  import { Button, FloatingBar, Icon, Separator, Tooltip } from "@context/ui";
  // Top floating Island Pods matching Canvas's 38px FloatingBar grammar (`p-1` + `h-7` controls +
  // 1px border, `10 + 4 = 14px` concentric squircle). Secondary context (parent breadcrumbs,
  // private/order/plan badges, section chips) sits quietly beneath on the Tier 0 plane.
  import { Copy } from "@context/dev-review";
  import { openContext } from "./context-window.svelte";
  import { copyPlain } from "./copy";
  import { nameFontOf } from "./namefont";
  import { bufferName } from "$shared/buffers";
  import { dayTitle } from "./plantext";
  import { hasKeys, panes, thisPane } from "./panes.svelte";
  import { syncTitle } from "./status";
  import { tally } from "./tally";
  import { used } from "./usage";
  import { switchTo, toggleThreads } from "./view.svelte";
  import Keys from "./Keys.svelte";
  import PinnedStrip from "./PinnedStrip.svelte";
  import SectionChips from "./SectionChips.svelte";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { openSwitcher } from "./pickers";
  import { ui } from "./ui.svelte";
  import ViewName from "./ViewName.svelte";

  const pane = thisPane();
  const { view } = pane;
  /** Several panes: a pane without the keyboard has its name dimmed. */
  const many = $derived(panes.list.length > 1);
  const here = $derived(hasKeys(pane));
  const primaryPane = $derived(pane === panes.list[0]);

  const threadCount = $derived(view.topThreads.length);
  const pinsTotal = $derived(view.pinGroups.reduce((sum, g) => sum + g.entries.length, 0));
  const pinsDue = $derived(view.pinGroups.find((g) => g.section === "due")?.entries.length ?? 0);
  const pinsVariant = $derived(pinsTotal === 1 ? (pinsDue ? "one_due" : "one") : pinsDue ? "many_due" : "many");
  const threadsVariant = $derived(
    threadCount === 1 ? (view.unfiledCount ? "one_unfiled" : "one") : view.unfiledCount ? "many_unfiled" : "many",
  );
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

{#snippet pinsDetail()}
  <Copy id="sidebar.header.pins_count" variant={pinsVariant} params={{ count: pinsTotal, due: pinsDue }} />
{/snippet}

{#snippet threadsDetail()}
  <Copy
    id="sidebar.header.threads_count"
    variant={threadsVariant}
    params={{ count: threadCount, unfiled: view.unfiledCount }}
  />
{/snippet}

<header class="shrink-0 px-2 pt-2 pb-1">
  <div class="flex min-w-0 items-center justify-between gap-2">
    <!-- Left 38px FloatingBar pod: current thread or view + semantic sync dot -->
    <FloatingBar class="min-w-0 shrink gap-0.5">
      <div class="flex h-7 min-w-0 items-center gap-1.5 rounded-pod-control pr-1 pl-2">
        {#if view.head}
          <Icon name="layers" class="size-3.5 shrink-0 text-muted-foreground" />
          <h1
            class="ui-trim min-w-0 truncate font-sans text-xs font-medium {(many && !here) || name?.derived
              ? 'text-muted-foreground'
              : 'text-foreground'}"
          >
            {name?.text ?? ""}
          </h1>
        {:else if view.pins}
          <ViewName name="sidebar.view.pins" detailSnippet={pinsTotal ? pinsDetail : undefined} />
        {:else if view.threadsView}
          <ViewName name="sidebar.view.threads" detailSnippet={threadsDetail} />
        {:else if view.over === "log"}
          <ViewName name="sidebar.view.log" detail={dayTitle(view.date, view.today)} plain />
        {:else if view.atGlance}
          <ViewName name="sidebar.view.glance" />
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
            class="inline-flex h-7 min-w-5 shrink-0 items-center justify-center gap-0.5 px-1"
          >
            <span class="size-1.5 rounded-full {syncDotClass}"></span>
            {#if sync.pending && sync.state !== "online"}
              <span class="font-sans text-3xs tabular-nums text-warning">{sync.pending}</span>
            {/if}
          </span>
        </Tooltip>
      {/if}
    </FloatingBar>

    <!-- Right 38px FloatingBar pod: unfiled inbox count + Context agents + quick switcher -->
    {#if !ui.bare && primaryPane}
      <FloatingBar class="shrink-0 gap-0.5">
        {#if view.unfiledCount && !view.threadsView}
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
              class="gap-1 px-2 text-muted-foreground tabular-nums hover:text-foreground"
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
        {#if !ui.inContextWindow}
          <Tooltip label={copyPlain("sidebar.mode.agents_title")} side="bottom" align="end">
            <Button
              variant="ghost"
              size="icon"
              aria-label={copyPlain("sidebar.mode.agents_title")}
              tabindex={-1}
              onclick={() => {
                used("agents.view", "click");
                openContext();
              }}
            >
              <Icon name="bot" class="size-3.5" />
            </Button>
          </Tooltip>
          <Separator orientation="vertical" class="mx-0.5 h-4" />
        {/if}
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
      </FloatingBar>
    {/if}
  </div>

  {#if view.parents.length}
    <div class="mt-1.5 flex min-w-0 flex-wrap items-center gap-1 px-0.5 text-3xs text-muted-foreground">
      <span class="shrink-0 text-muted-foreground/70"><Copy id="sidebar.header.in" /></span>
      {#each view.parents as p (p.id)}
        <button
          type="button"
          class="min-w-0 truncate rounded-sm bg-muted/60 px-1 {nameFontOf(p.id)} hover:bg-muted hover:text-foreground"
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
        <span
          class="flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 text-muted-foreground"
          title={copyPlain("sidebar.header.private_title")}
        >
          <Icon name="eye-off" class="size-3" /><Copy id="sidebar.header.private" />
        </span>
      {/if}
      {#if ordered}
        <span
          class="flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 whitespace-nowrap text-muted-foreground"
          title={copyPlain("sidebar.header.your_order_title")}
        >
          <Icon name="arrow-up-down" class="size-3" /><Copy id="sidebar.header.your_order" />
        </span>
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

  {#if view.over}<SectionChips />{/if}
</header>

<PinnedStrip />

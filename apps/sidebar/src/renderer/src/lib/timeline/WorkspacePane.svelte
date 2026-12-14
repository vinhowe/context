<script lang="ts">
  import { untrack } from "svelte";
  import { Copy } from "@context/dev-review";
  import {
    agentsMachines,
    AgentStatusDot,
    AgentTerminalActions,
    AgentTerminalPane,
    AgentThreadActions,
    AgentThreadPane,
    MainTopbar,
  } from "@context/agents";
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import BrowserHeader from "../browser/BrowserHeader.svelte";
  import BrowserViewport from "../browser/BrowserViewport.svelte";
  import { copyPlain } from "../copy";
  import EmbeddedCanvas from "../EmbeddedCanvas.svelte";
  import EmbeddedOutliner from "../EmbeddedOutliner.svelte";
  import { paneSurfaceKey } from "./layout";
  import { isTaskBrowserScoped, type LeafPaneNode, type PaneSurface } from "./types";
  import { describePaneSurface, isSurfaceLinkedToTask, useWorkspaceController } from "./workspace-controller.svelte";
  import WorkspacePanePicker from "./WorkspacePanePicker.svelte";

  const {
    pane,
    focused,
    zoomed,
    paneCount,
    overlayBlocking,
  }: {
    pane: LeafPaneNode | undefined;
    focused: boolean;
    zoomed: boolean;
    paneCount: number;
    overlayBlocking: boolean;
  } = $props();

  const ctrl = useWorkspaceController();
  const SPLIT_RIGHT_SHORTCUT = "⌘\\";
  const SPLIT_DOWN_SHORTCUT = "⇧⌘\\";

  // Guard against Svelte 5 transient teardown evaluations when a parent leaf splits or closes.
  const paneId = $derived(pane?.kind === "leaf" ? pane.id : "");
  const surface = $derived<PaneSurface | null>(pane?.kind === "leaf" ? pane.surface : null);
  const agentRef = $derived(
    surface?.kind === "agent" ? { environmentId: surface.environmentId, threadId: surface.threadId } : null,
  );
  const agentEnvId = $derived(agentRef?.environmentId ?? "");
  const agentThreadId = $derived(agentRef?.threadId ?? "");
  const canvasBoardId = $derived(surface?.kind === "canvas" ? surface.boardId : null);
  const multiPane = $derived(paneCount > 1);
  const showHeader = $derived(multiPane || zoomed || surface?.kind === "picker");

  const browserTab = $derived(
    surface?.kind === "browser"
      ? (ctrl.browserStore.snapshot.tabs.find((t) => t.uid === surface.tabUid) ?? null)
      : null,
  );
  const agentInfo = $derived(
    agentRef
      ? (ctrl.agentThreads.find(
          (a) => a.environmentId === agentRef.environmentId && a.threadId === agentRef.threadId,
        ) ?? null)
      : null,
  );
  const canvasInfo = $derived(canvasBoardId ? (ctrl.canvasBoards.find((b) => b.id === canvasBoardId) ?? null) : null);
  const outlinerInfo = $derived(
    surface?.kind === "outliner" ? (ctrl.outlinerThreads.find((o) => o.id === surface.threadId) ?? null) : null,
  );
  const terminalRef = $derived(surface?.kind === "terminal" ? surface : null);
  const terminalInfo = $derived(
    terminalRef
      ? (ctrl.terminals.find(
          (t) =>
            t.environmentId === terminalRef.environmentId &&
            t.threadId === terminalRef.threadId &&
            t.terminalId === terminalRef.terminalId,
        ) ?? null)
      : null,
  );

  const meta = $derived(
    surface
      ? describePaneSurface(surface, { browserTab, agentInfo, canvasInfo, outlinerInfo, terminalInfo })
      : { icon: "layout-grid" as const, title: "", subtitle: "" },
  );

  const canLinkLabel = $derived.by<string | null>(() => {
    const task = ctrl.timeline.activeTask;
    if (!task || !surface || surface.kind === "picker") return null;
    return isSurfaceLinkedToTask(task, surface) ? null : `+ ${task.name}`;
  });

  let outlinerNavSeq = 0;
  let lastOutlinerId = "";
  let outlinerTarget = $state<{ id: string; seq: number } | null>(null);
  let paneEl = $state<HTMLDivElement | null>(null);
  let browserViewportRef = $state<{ focus: () => void } | null>(null);
  let canvasRef = $state<{ focus: () => void } | null>(null);
  let outlinerRef = $state<{ focus: () => void } | null>(null);
  let terminalPaneRef = $state<{ focus: () => void } | null>(null);
  let pickerRef = $state<{ focus: () => void } | null>(null);

  // invariant-ignore: no-unreasoned-effect -- binds this paneId's active surface focus handler into WorkspaceController.paneFocus
  $effect(() => {
    const id = paneId;
    const kind = surface?.kind;
    if (!id || !kind) return;
    let handler: (() => void) | null = null;
    if (kind === "browser") {
      const ref = browserViewportRef;
      if (ref) handler = () => ref.focus();
    } else if (kind === "agent") {
      const el = paneEl;
      if (agentMachineKnown && el) handler = () => ctrl.focusAgentPane(el);
    } else if (kind === "canvas") {
      const ref = canvasRef;
      if (ref) handler = () => ref.focus();
    } else if (kind === "outliner") {
      const ref = outlinerRef;
      if (ref) handler = () => ref.focus();
    } else if (kind === "terminal") {
      const ref = terminalPaneRef;
      if (ref) handler = () => ref.focus();
    } else {
      const ref = pickerRef;
      if (ref) handler = () => ref.focus();
    }
    if (!handler) return;
    return untrack(() => ctrl.paneFocus.register(id, handler));
  });

  // invariant-ignore: no-unreasoned-effect -- forwards pane outliner threadId into EmbeddedOutliner when pane surface changes
  $effect(() => {
    if (surface?.kind !== "outliner") return;
    if (surface.threadId === lastOutlinerId) return;
    lastOutlinerId = surface.threadId;
    outlinerTarget = { id: surface.threadId, seq: ++outlinerNavSeq };
  });

  // invariant-ignore: no-unreasoned-effect -- syncs Canvas active board when this pane owns the live EmbeddedCanvas
  $effect(() => {
    if (!canvasBoardId || ctrl.primaryCanvasPaneId !== paneId) return;
    if (ctrl.canvasPalette.getActiveBoardId() !== canvasBoardId) {
      ctrl.canvasPalette.selectBoard(canvasBoardId);
    }
  });

  function focusThisPane(): void {
    if (!paneId || !surface) return;
    ctrl.timeline.focusPaneById(paneId);
    if (surface.kind === "browser" && ctrl.browserStore.snapshot.activeTabUid !== surface.tabUid) {
      ctrl.browserStore.selectTab(surface.tabUid);
    }
  }

  const isPrimaryCanvas = $derived(Boolean(canvasBoardId) && ctrl.primaryCanvasPaneId === paneId);
  const isPrimaryOutliner = $derived(surface?.kind === "outliner" && ctrl.primaryOutlinerPaneId === paneId);
  const agentMachineKnown = $derived(agentRef ? agentsMachines().some((m) => m.id === agentRef.environmentId) : false);
  const terminalMachineKnown = $derived(
    terminalRef ? agentsMachines().some((m) => m.id === terminalRef.environmentId) : false,
  );
  const browserSessionScope = $derived.by(() => {
    const task = ctrl.timeline.activeTask;
    if (!task) return null;
    return {
      taskName: task.name,
      scoped: isTaskBrowserScoped(task),
      onToggle: () => ctrl.toggleTaskBrowserSession(task.id),
      onClearData: () => ctrl.clearTaskBrowserData(task.id),
    };
  });
</script>

{#snippet singleInstancePlaceholder(icon: "pen" | "list-tree")}
  <div class="grid min-h-0 flex-1 place-items-center bg-background p-6 text-center">
    <div class="flex flex-col items-center gap-2">
      <Icon name={icon} class="size-5 text-muted-foreground" />
      <p class="text-xs font-medium text-foreground">{meta.title}</p>
      <p class="text-2xs text-muted-foreground">
        <Copy id="browser.multiplex.single_instance_hint" />
      </p>
      <Button variant="outline" size="sm" onclick={focusThisPane}>
        <Copy id="browser.multiplex.focus_here" />
      </Button>
    </div>
  </div>
{/snippet}

{#if surface && paneId}
  <div
    bind:this={paneEl}
    role="region"
    aria-label={meta.title}
    class={cn(
      "@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background",
      multiPane && !zoomed && focused && "ring-1 ring-inset ring-ring/50",
    )}
    data-workspace-pane={paneId}
    data-pane-kind={surface.kind}
    data-pane-surface-key={paneSurfaceKey(surface) ?? undefined}
    data-pane-focused={focused ? "true" : undefined}
    data-embedded-host={focused &&
    (surface.kind === "outliner" || surface.kind === "canvas" || surface.kind === "terminal")
      ? "active"
      : undefined}
    onpointerdowncapture={focusThisPane}
  >
    {#if showHeader}
      <div
        class={cn(
          "flex h-7 shrink-0 items-center justify-between gap-1.5 border-b px-2 text-xs select-none transition-colors",
          focused
            ? "border-primary/40 bg-sidebar-accent text-foreground"
            : "border-sidebar-border bg-sidebar text-muted-foreground",
        )}
        data-workspace-pane-header
        data-focused={focused ? "true" : undefined}
        role="presentation"
        onpointerdown={focusThisPane}
      >
        <div class="flex min-w-0 flex-1 items-center gap-1.5">
          <span class={cn("size-1.5 shrink-0 rounded-full", focused ? "bg-primary" : "bg-muted-foreground/30")}></span>
          {#if agentRef && agentInfo}
            <AgentStatusDot status={agentInfo.status ?? "idle"} />
          {:else}
            <Icon name={meta.icon} class="size-3 shrink-0" />
          {/if}
          <span class={cn("truncate", focused && "font-medium")}>{meta.title}</span>
          {#if meta.subtitle}
            <span class="hidden truncate text-2xs text-muted-foreground/75 @sm:inline">{meta.subtitle}</span>
          {/if}
          {#if zoomed && multiPane}
            <button
              type="button"
              tabindex={-1}
              class="shrink-0 rounded-control bg-primary/15 px-1.5 py-0.5 text-3xs font-medium text-primary hover:bg-primary/25"
              onclick={(e: MouseEvent) => {
                e.stopPropagation();
                ctrl.timeline.togglePaneZoom(paneId);
              }}
            >
              <Copy id="browser.multiplex.zoomed_badge" params={{ count: paneCount }} />
            </button>
          {/if}
        </div>

        <div class="flex shrink-0 items-center gap-0.5">
          {#if agentRef && agentMachineKnown}
            <AgentThreadActions
              environmentId={agentEnvId}
              threadId={agentThreadId}
              compact
              onArchived={() => ctrl.handleArchivedAgentPane(paneId, agentEnvId, agentThreadId, meta.title)}
            />
            <span class="mx-0.5 h-3 w-px shrink-0 bg-sidebar-border" aria-hidden="true"></span>
          {:else if terminalRef && terminalMachineKnown}
            <AgentTerminalActions
              environmentId={terminalRef.environmentId}
              threadId={terminalRef.threadId}
              terminalId={terminalRef.terminalId}
              cwd={terminalRef.cwd}
              compact
            />
            <span class="mx-0.5 h-3 w-px shrink-0 bg-sidebar-border" aria-hidden="true"></span>
          {/if}
          {#if canLinkLabel}
            <Button
              variant="ghost"
              size="sm"
              tabindex={-1}
              class="h-5 px-1.5 text-3xs text-muted-foreground hover:text-foreground"
              onclick={(e: MouseEvent) => {
                e.stopPropagation();
                ctrl.linkSurfaceToActiveTask(surface, meta.title);
              }}
            >
              <Icon name="link" class="size-2.5" />
              <span class="max-w-24 truncate">{canLinkLabel}</span>
            </Button>
          {/if}
          <Tooltip label={copyPlain("browser.multiplex.swap_pane")} side="bottom">
            <Button
              variant="ghost"
              size="icon-xs"
              tabindex={-1}
              aria-label={copyPlain("browser.multiplex.swap_pane")}
              class="text-muted-foreground"
              onclick={(e: MouseEvent) => {
                e.stopPropagation();
                ctrl.timeline.replacePaneSurface(paneId, { kind: "picker" });
              }}
            >
              <Icon name="search" class="size-3" />
            </Button>
          </Tooltip>
          <Tooltip label={copyPlain("browser.multiplex.split_right")} shortcut={SPLIT_RIGHT_SHORTCUT} side="bottom">
            <Button
              variant="ghost"
              size="icon-xs"
              tabindex={-1}
              aria-label={copyPlain("browser.multiplex.split_right")}
              class="text-muted-foreground"
              onclick={(e: MouseEvent) => {
                e.stopPropagation();
                ctrl.timeline.splitPaneById(paneId, "row", { kind: "picker" });
              }}
            >
              <Icon name="distribute-h" class="size-3" />
            </Button>
          </Tooltip>
          <Tooltip label={copyPlain("browser.multiplex.split_down")} shortcut={SPLIT_DOWN_SHORTCUT} side="bottom">
            <Button
              variant="ghost"
              size="icon-xs"
              tabindex={-1}
              aria-label={copyPlain("browser.multiplex.split_down")}
              class="text-muted-foreground"
              onclick={(e: MouseEvent) => {
                e.stopPropagation();
                ctrl.timeline.splitPaneById(paneId, "col", { kind: "picker" });
              }}
            >
              <Icon name="distribute-v" class="size-3" />
            </Button>
          </Tooltip>
          {#if multiPane}
            {@const zoomLabel = copyPlain(zoomed ? "browser.multiplex.unzoom_pane" : "browser.multiplex.zoom_pane")}
            <Tooltip label={zoomLabel} shortcut="⇧⌘M" side="bottom">
              <Button
                variant={zoomed ? "secondary" : "ghost"}
                size="icon-xs"
                tabindex={-1}
                aria-label={zoomLabel}
                class={cn(!zoomed && "text-muted-foreground")}
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  ctrl.timeline.togglePaneZoom(paneId);
                }}
              >
                <Icon name="maximize" class="size-3" />
              </Button>
            </Tooltip>
            <Tooltip label={copyPlain("browser.multiplex.close_pane")} shortcut="⌘W" side="bottom" align="end">
              <Button
                variant="ghost"
                size="icon-xs"
                tabindex={-1}
                aria-label={copyPlain("browser.multiplex.close_pane")}
                class="text-muted-foreground"
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  ctrl.timeline.closePaneById(paneId);
                }}
              >
                <Icon name="x" class="size-3" />
              </Button>
            </Tooltip>
          {/if}
        </div>
      </div>
    {/if}

    {#if surface.kind === "browser"}
      {#snippet browserBar()}
        <BrowserHeader
          store={ctrl.browserStore}
          tab={browserTab}
          visibleTabs={ctrl.liveTabs}
          {focused}
          showExtensions={focused || !multiPane}
          sessionScope={browserSessionScope}
          onSelectTab={(uid: string) => {
            const chosen = ctrl.browserStore.snapshot.tabs.find((t) => t.uid === uid);
            ctrl.pickSurfaceForPane(paneId, { kind: "browser", tabUid: uid }, chosen ? chosen.title || chosen.url : "");
          }}
          onOpenExtensions={ctrl.openExtensions}
        />
      {/snippet}
      {#if !showHeader}
        <MainTopbar leadingPadding="pl-2" trailingPadding="pr-2">{@render browserBar()}</MainTopbar>
      {:else}
        <div
          class="flex h-(--topbar-height) min-w-0 shrink-0 items-center overflow-hidden border-b border-border bg-background px-2"
        >
          {@render browserBar()}
        </div>
      {/if}
      <BrowserViewport
        bind:this={browserViewportRef}
        store={ctrl.browserStore}
        active={focused}
        {overlayBlocking}
        tabUid={surface.tabUid}
        {paneId}
        slotRegistry={ctrl.slotRegistry}
        onNewTab={() => ctrl.openNewBrowserTab(undefined, paneId)}
      />
    {:else if agentRef}
      {#if agentMachineKnown}
        {#key `${agentRef.environmentId}/${agentRef.threadId}`}
          <div class="flex min-h-0 flex-1 flex-col bg-background">
            <AgentThreadPane
              environmentId={agentEnvId}
              threadId={agentThreadId}
              paneActive={focused}
              showTopbar={!showHeader}
              onArchived={() => ctrl.handleArchivedAgentPane(paneId, agentEnvId, agentThreadId, meta.title)}
            />
          </div>
        {/key}
      {:else}
        <div class="grid min-h-0 flex-1 place-items-center bg-background p-6 text-center">
          <p class="text-xs text-muted-foreground">
            <Copy id="agents.app.machine_waiting" />
          </p>
        </div>
      {/if}
    {:else if canvasBoardId}
      {#if isPrimaryCanvas && ctrl.storeReady}
        <EmbeddedCanvas
          bind:this={canvasRef}
          active={focused}
          visible={true}
          hostConfig={ctrl.canvasHostConfig(canvasBoardId)}
          onActiveChange={ctrl.canvasPalette.setActive}
        />
      {:else}
        {@render singleInstancePlaceholder("pen")}
      {/if}
    {:else if surface.kind === "outliner"}
      {#if isPrimaryOutliner}
        <EmbeddedOutliner
          bind:this={outlinerRef}
          active={focused}
          compact={multiPane}
          autoFocus={focused}
          targetThread={outlinerTarget}
          onSecretChange={ctrl.setOutlinerSecret}
        />
      {:else}
        {@render singleInstancePlaceholder("list-tree")}
      {/if}
    {:else if terminalRef}
      {#if terminalMachineKnown}
        {#key `${terminalRef.environmentId}/${terminalRef.threadId}/${terminalRef.terminalId}`}
          <div class="flex min-h-0 flex-1 flex-col bg-background">
            <AgentTerminalPane
              bind:this={terminalPaneRef}
              environmentId={terminalRef.environmentId}
              threadId={terminalRef.threadId}
              terminalId={terminalRef.terminalId}
              cwd={terminalRef.cwd}
              paneActive={focused}
              showTopbar={!showHeader}
              onOpenUrl={(url: string) => ctrl.openNewBrowserTab(url, undefined, true)}
              onClose={() => {
                if (multiPane) ctrl.timeline.closePaneById(paneId);
                else ctrl.timeline.replacePaneSurface(paneId, { kind: "picker" });
              }}
            />
          </div>
        {/key}
      {:else}
        <div class="grid min-h-0 flex-1 place-items-center bg-background p-6 text-center">
          <p class="text-xs text-muted-foreground">
            <Copy id="agents.app.machine_waiting" />
          </p>
        </div>
      {/if}
    {:else}
      <WorkspacePanePicker
        bind:this={pickerRef}
        {paneId}
        {focused}
        canClose={multiPane}
        onCancel={() => {
          if (multiPane) ctrl.timeline.closePaneById(paneId);
        }}
      />
    {/if}
  </div>
{/if}

<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { agentsMachines, AgentThreadPane } from "@context/agents";
  import { Button, Icon, cn } from "@context/ui";
  import BrowserHeader from "../browser/BrowserHeader.svelte";
  import BrowserViewport from "../browser/BrowserViewport.svelte";
  import EmbeddedCanvas from "../EmbeddedCanvas.svelte";
  import EmbeddedOutliner from "../EmbeddedOutliner.svelte";
  import { describePaneSurface, isSurfaceLinkedToTask, type WorkspaceStageContext } from "./stage-context";
  import type { LeafPaneNode, PaneSurface } from "./types";
  import WorkspacePaneHeader from "./WorkspacePaneHeader.svelte";
  import WorkspacePanePicker from "./WorkspacePanePicker.svelte";

  const {
    pane,
    focused,
    zoomed,
    paneCount,
    overlayBlocking,
    ctx,
  }: {
    pane: LeafPaneNode;
    focused: boolean;
    zoomed: boolean;
    paneCount: number;
    overlayBlocking: boolean;
    ctx: WorkspaceStageContext;
  } = $props();

  const surface = $derived(pane.surface);
  const multiPane = $derived(paneCount > 1);
  const showHeader = $derived(multiPane || zoomed || surface.kind === "picker");

  const browserTab = $derived(
    surface.kind === "browser" ? (ctx.browserStore.snapshot.tabs.find((t) => t.uid === surface.tabUid) ?? null) : null,
  );
  const agentInfo = $derived(
    surface.kind === "agent"
      ? (ctx
          .getAgentThreads()
          .find((a) => a.environmentId === surface.environmentId && a.threadId === surface.threadId) ?? null)
      : null,
  );
  const canvasInfo = $derived(
    surface.kind === "canvas" ? (ctx.getCanvasBoards().find((b) => b.id === surface.boardId) ?? null) : null,
  );
  const outlinerInfo = $derived(
    surface.kind === "outliner" ? (ctx.getOutlinerThreads().find((o) => o.id === surface.threadId) ?? null) : null,
  );

  const meta = $derived(describePaneSurface(surface, { browserTab, agentInfo, canvasInfo, outlinerInfo }));

  const canLinkLabel = $derived.by<string | null>(() => {
    const task = ctx.timeline.activeTask;
    if (!task || surface.kind === "picker") return null;
    return isSurfaceLinkedToTask(task, surface) ? null : `+ ${task.name}`;
  });

  let outlinerNavSeq = 0;
  let lastOutlinerId = "";
  let outlinerTarget = $state<{ id: string; seq: number } | null>(null);

  // invariant-ignore: no-unreasoned-effect -- forwards pane outliner threadId into EmbeddedOutliner when pane surface changes
  $effect(() => {
    if (surface.kind !== "outliner") return;
    if (surface.threadId === lastOutlinerId) return;
    lastOutlinerId = surface.threadId;
    outlinerTarget = { id: surface.threadId, seq: ++outlinerNavSeq };
  });

  // invariant-ignore: no-unreasoned-effect -- syncs Canvas active board when this pane owns the live EmbeddedCanvas
  $effect(() => {
    if (surface.kind !== "canvas" || ctx.getPrimaryCanvasPaneId() !== pane.id) return;
    if (ctx.canvasPalette.getActiveBoardId() !== surface.boardId) {
      ctx.canvasPalette.selectBoard(surface.boardId);
    }
  });

  function focusThisPane(): void {
    ctx.timeline.focusPaneById(pane.id);
    if (surface.kind === "browser" && browserTab && ctx.browserStore.snapshot.activeTabId !== browserTab.id) {
      ctx.browserStore.selectTab(browserTab.id);
    }
  }

  const isPrimaryCanvas = $derived(surface.kind === "canvas" && ctx.getPrimaryCanvasPaneId() === pane.id);
  const isPrimaryOutliner = $derived(surface.kind === "outliner" && ctx.getPrimaryOutlinerPaneId() === pane.id);
  const agentMachineKnown = $derived(
    surface.kind === "agent" ? agentsMachines().some((m) => m.id === surface.environmentId) : false,
  );
  const isTransparent = $derived(surface.kind === "browser" && browserTab !== null && !browserTab.unloaded);
</script>

<div
  role="region"
  aria-label={meta.title}
  class={cn(
    "@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
    isTransparent ? "bg-transparent" : "bg-background",
    multiPane && !zoomed && focused && "ring-1 ring-inset ring-ring/50",
  )}
  data-workspace-pane={pane.id}
  data-pane-kind={surface.kind}
  data-pane-focused={focused ? "true" : undefined}
  onpointerdown={focusThisPane}
>
  {#if showHeader}
    <WorkspacePaneHeader
      icon={meta.icon}
      title={meta.title}
      subtitle={meta.subtitle}
      {focused}
      {zoomed}
      {paneCount}
      {canLinkLabel}
      onFocus={focusThisPane}
      onLinkToWorkspace={() => ctx.onLinkSurfaceToActiveTask(surface, meta.title)}
      onSwap={() => ctx.timeline.replacePaneSurface(pane.id, { kind: "picker" })}
      onSplitRight={() => ctx.timeline.splitPaneById(pane.id, "row", { kind: "picker" })}
      onSplitDown={() => ctx.timeline.splitPaneById(pane.id, "col", { kind: "picker" })}
      onToggleZoom={() => ctx.timeline.togglePaneZoom(pane.id)}
      onClose={() => ctx.timeline.closePaneById(pane.id)}
    />
  {/if}

  {#if surface.kind === "browser"}
    {#if focused || !multiPane}
      <div class="flex h-(--topbar-height) shrink-0 items-center border-b border-border bg-background px-2">
        <BrowserHeader
          store={ctx.browserStore}
          tab={browserTab}
          onSelectTab={(id: number) => {
            const chosen = ctx.browserStore.snapshot.tabs.find((t) => t.id === id);
            if (chosen) {
              ctx.onPickSurfaceForPane(pane.id, { kind: "browser", tabUid: chosen.uid }, chosen.title || chosen.url);
            } else {
              ctx.browserStore.selectTab(id);
            }
          }}
          onOpenExtensions={ctx.onOpenExtensions}
        />
      </div>
    {/if}
    <BrowserViewport
      store={ctx.browserStore}
      active={focused}
      {overlayBlocking}
      tabId={browserTab?.id ?? null}
      paneId={pane.id}
      slotRegistry={ctx.slotRegistry}
      onNewTab={() => ctx.onNewBrowserTabForPane(pane.id)}
      onReopenTab={ctx.onReopenBrowserTab}
      onCloseActiveTab={() => {
        if (browserTab) ctx.onCloseBrowserTab(browserTab.id);
      }}
    />
  {:else if surface.kind === "agent"}
    {#if agentMachineKnown}
      {#key `${surface.environmentId}/${surface.threadId}`}
        <div class="flex min-h-0 flex-1 flex-col bg-background">
          <AgentThreadPane
            environmentId={surface.environmentId}
            threadId={surface.threadId}
            paneActive={focused}
            showTopbar={!showHeader}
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
  {:else if surface.kind === "canvas"}
    {#if isPrimaryCanvas && ctx.isStoreReady()}
      <EmbeddedCanvas
        active={focused}
        hostConfig={ctx.getCanvasHostConfig(surface.boardId)}
        onActiveChange={ctx.canvasPalette.setActive}
      />
    {:else}
      <div class="grid min-h-0 flex-1 place-items-center bg-background p-6 text-center">
        <div class="flex flex-col items-center gap-2">
          <Icon name="pen" class="size-5 text-muted-foreground" />
          <p class="text-xs font-medium text-foreground">{meta.title}</p>
          <p class="text-2xs text-muted-foreground">
            <Copy id="browser.multiplex.single_instance_hint" />
          </p>
          <Button variant="outline" size="sm" onclick={focusThisPane}>
            <Copy id="browser.multiplex.focus_here" />
          </Button>
        </div>
      </div>
    {/if}
  {:else if surface.kind === "outliner"}
    {#if isPrimaryOutliner}
      <EmbeddedOutliner active={focused} compact={multiPane} autoFocus={focused} targetThread={outlinerTarget} />
    {:else}
      <div class="grid min-h-0 flex-1 place-items-center bg-background p-6 text-center">
        <div class="flex flex-col items-center gap-2">
          <Icon name="list-tree" class="size-5 text-muted-foreground" />
          <p class="text-xs font-medium text-foreground">{meta.title}</p>
          <p class="text-2xs text-muted-foreground">
            <Copy id="browser.multiplex.single_instance_hint" />
          </p>
          <Button variant="outline" size="sm" onclick={focusThisPane}>
            <Copy id="browser.multiplex.focus_here" />
          </Button>
        </div>
      </div>
    {/if}
  {:else}
    <WorkspacePanePicker
      activeTask={ctx.timeline.activeTask}
      liveTabs={ctx.browserStore.snapshot.tabs}
      agentThreads={ctx.getAgentThreads()}
      canvasBoards={ctx.getCanvasBoards()}
      outlinerThreads={ctx.getOutlinerThreads()}
      canClose={multiPane}
      onPickSurface={(nextSurface: PaneSurface, title: string) => ctx.onPickSurfaceForPane(pane.id, nextSurface, title)}
      onNewBrowserTab={() => ctx.onNewBrowserTabForPane(pane.id)}
      onCreateOutliner={(name: string) => ctx.onCreateOutlinerForPane(pane.id, name)}
      onCreateCanvas={(title: string) => ctx.onCreateCanvasForPane(pane.id, title)}
      onCancel={() => {
        if (multiPane) ctx.timeline.closePaneById(pane.id);
      }}
    />
  {/if}
</div>

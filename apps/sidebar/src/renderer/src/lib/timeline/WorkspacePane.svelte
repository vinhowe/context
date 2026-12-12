<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { agentsMachines, AgentTerminalPane, AgentThreadPane, MainTopbar } from "@context/agents";
  import { Button, Icon, cn } from "@context/ui";
  import BrowserHeader from "../browser/BrowserHeader.svelte";
  import BrowserViewport from "../browser/BrowserViewport.svelte";
  import EmbeddedCanvas from "../EmbeddedCanvas.svelte";
  import EmbeddedOutliner from "../EmbeddedOutliner.svelte";
  import { paneSurfaceKey } from "./layout";
  import { describePaneSurface, isSurfaceLinkedToTask, type WorkspaceStageContext } from "./stage-context";
  import type { TerminalLaunchTarget } from "./terminal-actions";
  import { isTaskBrowserScoped, type LeafPaneNode, type PaneSurface } from "./types";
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
    pane: LeafPaneNode | undefined;
    focused: boolean;
    zoomed: boolean;
    paneCount: number;
    overlayBlocking: boolean;
    ctx: WorkspaceStageContext;
  } = $props();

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
    surface?.kind === "browser" ? (ctx.browserStore.snapshot.tabs.find((t) => t.uid === surface.tabUid) ?? null) : null,
  );
  const agentInfo = $derived(
    agentRef
      ? (ctx
          .getAgentThreads()
          .find((a) => a.environmentId === agentRef.environmentId && a.threadId === agentRef.threadId) ?? null)
      : null,
  );
  const canvasInfo = $derived(
    canvasBoardId ? (ctx.getCanvasBoards().find((b) => b.id === canvasBoardId) ?? null) : null,
  );
  const outlinerInfo = $derived(
    surface?.kind === "outliner" ? (ctx.getOutlinerThreads().find((o) => o.id === surface.threadId) ?? null) : null,
  );
  const terminalRef = $derived(surface?.kind === "terminal" ? surface : null);
  const terminalInfo = $derived(
    terminalRef
      ? (ctx
          .getTerminals()
          .find(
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
    const task = ctx.timeline.activeTask;
    if (!task || !surface || surface.kind === "picker") return null;
    return isSurfaceLinkedToTask(task, surface) ? null : `+ ${task.name}`;
  });

  let outlinerNavSeq = 0;
  let lastOutlinerId = "";
  let outlinerTarget = $state<{ id: string; seq: number } | null>(null);

  // invariant-ignore: no-unreasoned-effect -- forwards pane outliner threadId into EmbeddedOutliner when pane surface changes
  $effect(() => {
    if (surface?.kind !== "outliner") return;
    if (surface.threadId === lastOutlinerId) return;
    lastOutlinerId = surface.threadId;
    outlinerTarget = { id: surface.threadId, seq: ++outlinerNavSeq };
  });

  // invariant-ignore: no-unreasoned-effect -- syncs Canvas active board when this pane owns the live EmbeddedCanvas
  $effect(() => {
    if (!canvasBoardId || ctx.getPrimaryCanvasPaneId() !== paneId) return;
    if (ctx.canvasPalette.getActiveBoardId() !== canvasBoardId) {
      ctx.canvasPalette.selectBoard(canvasBoardId);
    }
  });

  function focusThisPane(): void {
    if (!paneId || !surface) return;
    ctx.timeline.focusPaneById(paneId);
    if (surface.kind === "browser" && ctx.browserStore.snapshot.activeTabUid !== surface.tabUid) {
      ctx.browserStore.selectTab(surface.tabUid);
    }
  }

  const isPrimaryCanvas = $derived(Boolean(canvasBoardId) && ctx.getPrimaryCanvasPaneId() === paneId);
  const isPrimaryOutliner = $derived(surface?.kind === "outliner" && ctx.getPrimaryOutlinerPaneId() === paneId);
  const agentMachineKnown = $derived(agentRef ? agentsMachines().some((m) => m.id === agentRef.environmentId) : false);
  const terminalMachineKnown = $derived(
    terminalRef ? agentsMachines().some((m) => m.id === terminalRef.environmentId) : false,
  );
  const browserSessionScope = $derived.by(() => {
    const task = ctx.timeline.activeTask;
    if (!task || !ctx.onToggleTaskBrowserSession || !ctx.onClearTaskBrowserData) return null;
    const toggle = ctx.onToggleTaskBrowserSession;
    const clear = ctx.onClearTaskBrowserData;
    return {
      taskName: task.name,
      scoped: isTaskBrowserScoped(task),
      onToggle: () => toggle(task.id),
      onClearData: () => clear(task.id),
    };
  });
  const isTransparent = $derived(surface?.kind === "browser" && browserTab !== null && !browserTab.unloaded);
</script>

{#if surface && paneId}
  <div
    role="region"
    aria-label={meta.title}
    class={cn(
      "@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
      isTransparent ? "bg-transparent" : "bg-background",
      multiPane && !zoomed && focused && "ring-1 ring-inset ring-ring/50",
    )}
    data-workspace-pane={paneId}
    data-pane-kind={surface.kind}
    data-pane-surface-key={paneSurfaceKey(surface) ?? undefined}
    data-pane-focused={focused ? "true" : undefined}
    onpointerdowncapture={focusThisPane}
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
        onSwap={() => ctx.timeline.replacePaneSurface(paneId, { kind: "picker" })}
        onSplitRight={() => ctx.timeline.splitPaneById(paneId, "row", { kind: "picker" })}
        onSplitDown={() => ctx.timeline.splitPaneById(paneId, "col", { kind: "picker" })}
        onToggleZoom={() => ctx.timeline.togglePaneZoom(paneId)}
        onClose={() => ctx.timeline.closePaneById(paneId)}
      />
    {/if}

    {#if surface.kind === "browser"}
      {#snippet browserBar()}
        <BrowserHeader
          store={ctx.browserStore}
          tab={browserTab}
          visibleTabs={ctx.getPickerLiveTabs?.()}
          showExtensions={focused || !multiPane}
          sessionScope={browserSessionScope}
          onSelectTab={(uid: string) => {
            const chosen = ctx.browserStore.snapshot.tabs.find((t) => t.uid === uid);
            ctx.onPickSurfaceForPane(
              paneId,
              { kind: "browser", tabUid: uid },
              chosen ? chosen.title || chosen.url : "",
            );
          }}
          onOpenExtensions={ctx.onOpenExtensions}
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
        store={ctx.browserStore}
        active={focused}
        {overlayBlocking}
        tabUid={surface.tabUid}
        {paneId}
        slotRegistry={ctx.slotRegistry}
        onNewTab={() => ctx.onNewBrowserTabForPane(paneId)}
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
      {#if isPrimaryCanvas && ctx.isStoreReady()}
        <EmbeddedCanvas
          active={focused}
          hostConfig={ctx.getCanvasHostConfig(canvasBoardId)}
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
        <EmbeddedOutliner
          active={focused}
          compact={multiPane}
          autoFocus={focused}
          targetThread={outlinerTarget}
          onSecretChange={ctx.onOutlinerSecretChange}
        />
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
    {:else if terminalRef}
      {#if terminalMachineKnown}
        {#key `${terminalRef.environmentId}/${terminalRef.threadId}/${terminalRef.terminalId}`}
          <div class="flex min-h-0 flex-1 flex-col bg-background">
            <AgentTerminalPane
              environmentId={terminalRef.environmentId}
              threadId={terminalRef.threadId}
              terminalId={terminalRef.terminalId}
              cwd={terminalRef.cwd}
              paneActive={focused}
              showTopbar={!showHeader}
              onOpenUrl={ctx.onOpenTerminalUrl}
              onClose={() => {
                if (multiPane) ctx.timeline.closePaneById(paneId);
                else ctx.timeline.replacePaneSurface(paneId, { kind: "picker" });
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
        browserStore={ctx.browserStore}
        activeTask={ctx.timeline.activeTask}
        activeLayout={ctx.timeline.activeLayout}
        {paneId}
        {focused}
        liveTabs={ctx.getPickerLiveTabs?.() ?? ctx.browserStore.snapshot.tabs}
        agentThreads={ctx.getPickerAgentThreads?.() ?? ctx.getAgentThreads()}
        canvasBoards={ctx.getPickerCanvasBoards?.() ?? ctx.getCanvasBoards()}
        outlinerThreads={ctx.getOutlinerThreads()}
        terminals={ctx.getPickerTerminals?.() ?? ctx.getTerminals()}
        canClose={multiPane}
        onPickSurface={(nextSurface: PaneSurface, title: string, split?: boolean) =>
          ctx.onPickSurfaceForPane(paneId, nextSurface, title, split)}
        onOpenUrl={(url?: string, split?: boolean) => ctx.onNewBrowserTabForPane(paneId, url, split)}
        onCreateOutliner={(name: string) => ctx.onCreateOutlinerForPane(paneId, name)}
        onCreateCanvas={(title: string) => ctx.onCreateCanvasForPane(paneId, title)}
        onCreateTerminal={(target?: TerminalLaunchTarget) => ctx.onCreateTerminalForPane(paneId, target)}
        onCancel={() => {
          if (multiPane) ctx.timeline.closePaneById(paneId);
        }}
      />
    {/if}
  </div>
{/if}

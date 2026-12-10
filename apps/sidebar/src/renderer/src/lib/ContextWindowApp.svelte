<script lang="ts">
  // Primary Context window (#context, main/context-window.ts): mounts the Context shell on the
  // same Electron process and LiveStore as the Sidebar strip, with a multi-pane workspace
  // multiplexer spanning embedded Chrome, Agent threads, Outliner, and native WebGPU Canvas.
  import { onMount, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import {
    agentsEnvironmentId,
    agentsLayout,
    agentsRoute,
    agentThreadSummaries,
    AgentsView,
    mruStore,
    type AgentDraftSeed,
  } from "@context/agents";
  import type { CanvasHostConfig } from "@context/canvas-web/host";
  import type { BuildInfo } from "$shared/ipc";
  import { titleOf } from "$shared/model";
  import { BrowserStore } from "./browser/browser.svelte";
  import { BrowserPaneSlotRegistry } from "./browser/pane-slots.svelte";
  import { createBrowserPaletteProvider } from "./browser/palette";
  import BrowserExtensionsHeader from "./browser/BrowserExtensionsHeader.svelte";
  import BrowserExtensionsView from "./browser/BrowserExtensionsView.svelte";
  import BrowserHeader from "./browser/BrowserHeader.svelte";
  import BrowserViewport from "./browser/BrowserViewport.svelte";
  import BrowserOverlayLayer from "./browser/overlay/BrowserOverlayLayer.svelte";
  import { CanvasBoardsStore } from "./canvas-boards.svelte";
  import { createCanvasPaletteBridge } from "./canvas-palette-provider";
  import { copyStore } from "./copy";
  import EmbeddedCanvas from "./EmbeddedCanvas.svelte";
  import EmbeddedOutliner from "./EmbeddedOutliner.svelte";
  import { createOutlinerPaletteProvider } from "./outliner-palette-provider";
  import { createSidebarReviewTransport } from "./review";
  import { store as outlinerStore } from "./store.svelte";
  import { createContextTimelineHost } from "./timeline/host.svelte";
  import { findPaneById, listLeaves, paneSurfaceKey } from "./timeline/layout";
  import {
    applyContextOpenTarget,
    buildWorkspaceStageContext,
    closeActiveWorkspaceItem,
    computeFocusedSurfaceKey,
    createCanvasHostConfig,
    createHostCommandRouter,
    createLiveFramesBridge,
    createWorkspaceSurfaceActions,
    emptyNavTargets,
    fallbackSurface,
    httpBaseFromHub,
    isUtilityView,
    linkEntryToAgentThread,
    reconcileHydratedBrowserTab,
    surfaceFromRoute,
    type NavTargetState,
    type RouteFallbackDeps,
  } from "./timeline/multiplex-controller.svelte";
  import { matchMultiplexKey } from "./timeline/multiplex-keys";
  import { TimelineStore } from "./timeline/store.svelte";
  import TaskTimelineSidebar from "./timeline/TaskTimelineSidebar.svelte";
  import TimelineNavControls from "./timeline/TimelineNavControls.svelte";
  import TimelineOverlays from "./timeline/TimelineOverlays.svelte";
  import type { CanvasBoardOption, OutlinerThreadOption } from "./timeline/types";
  import WorkspaceStage from "./timeline/WorkspaceStage.svelte";
  import { track } from "./track";

  const reviewTransport = createSidebarReviewTransport();
  setCopyStore(copyStore);
  document.title = "Context";
  const isMac = navigator.userAgent.includes("Mac");
  if (isMac) document.documentElement.dataset.titlebar = "mac";

  let navTargets = $state<NavTargetState>(emptyNavTargets());
  let issuesUrl = $state("");
  let canvasServer = $state<string | null>(null);
  let storeReady = $state(false);
  let buildInfo = $state<BuildInfo | null>(null);
  let splitDragging = $state(false);
  let navSeq = 0;

  const browserStore = new BrowserStore();
  const slotRegistry = new BrowserPaneSlotRegistry(browserStore);
  const timeline = new TimelineStore();
  const canvasBoardsStore = new CanvasBoardsStore();
  const liveFramesBridge = createLiveFramesBridge();

  const canvasPalette = createCanvasPaletteBridge({
    copyStore,
    openQuickPalette: () => mruStore.toggleQuick(),
    onOpenBoard: (boardId) => ws.openCanvasBoard(boardId),
  });

  const activeLayout = $derived(timeline.activeLayout);
  const multiplexActive = $derived(Boolean(activeLayout) && !isUtilityView(agentsRoute.current.view));
  const browserRouteActive = $derived(agentsRoute.current.view === "browser");
  const extensionsRouteActive = $derived(agentsRoute.current.view === "extensions");
  const agentThreads = $derived(agentThreadSummaries());

  const outlinerThreads = $derived.by<readonly OutlinerThreadOption[]>(() => {
    track(outlinerStore.rev);
    if (!outlinerStore.ready) return [];
    const hidden = outlinerStore.model.privacy.scope(outlinerStore.model);
    return outlinerStore.model
      .threads()
      .filter((t) => !hidden.has(t.id) && t.state !== "resolved")
      .map((t) => ({ id: t.id, title: titleOf(t) }));
  });

  const canvasBoards = $derived.by<readonly CanvasBoardOption[]>(() => {
    const live = canvasPalette.getBoards();
    return live.length > 0 ? live : canvasBoardsStore.boards;
  });

  const visibleLeaves = $derived.by(() => {
    if (!activeLayout) return [];
    const zoomed = activeLayout.zoomedPaneId ? findPaneById(activeLayout.root, activeLayout.zoomedPaneId) : null;
    return zoomed ? [zoomed] : listLeaves(activeLayout.root);
  });

  const visibleSurfaceKeys = $derived.by<ReadonlySet<string>>(() => {
    const set = new SvelteSet<string>();
    for (const leaf of visibleLeaves) {
      const k = paneSurfaceKey(leaf.surface);
      if (k) set.add(k);
    }
    return set;
  });

  const routeFallback = $derived<RouteFallbackDeps>({
    route: agentsRoute.current,
    localEnvironmentId: agentsEnvironmentId(),
    activeTab: browserStore.activeTab,
    canvasBoardId: navTargets.canvasBoardId ?? canvasPalette.getActiveBoardId() ?? canvasBoards[0]?.id ?? null,
    outlinerThreadId: navTargets.outlinerThread?.id ?? outlinerThreads[0]?.id ?? null,
  });

  const focusedSurfaceKey = $derived(computeFocusedSurfaceKey(multiplexActive, activeLayout, routeFallback));
  const visibleBrowserPaneIds = $derived.by<ReadonlySet<string>>(() => {
    const ids = new SvelteSet<string>();
    if (!multiplexActive) return ids;
    for (const leaf of visibleLeaves) {
      const surface = leaf.surface;
      if (surface.kind === "browser" && browserStore.snapshot.tabs.some((t) => t.uid === surface.tabUid)) {
        ids.add(leaf.id);
      }
    }
    return ids;
  });
  const browserHole = $derived(visibleBrowserPaneIds.size > 0);
  const browserPaneFocused = $derived(
    multiplexActive ? timeline.focusedPane?.surface.kind === "browser" : browserRouteActive,
  );

  function primaryPaneForKind(kind: "canvas" | "outliner"): string | null {
    const focused = activeLayout ? findPaneById(activeLayout.root, activeLayout.focusedPaneId) : null;
    if (focused?.surface.kind === kind) return focused.id;
    return visibleLeaves.find((l) => l.surface.kind === kind)?.id ?? null;
  }

  const primaryCanvasPaneId = $derived(primaryPaneForKind("canvas"));
  const primaryOutlinerPaneId = $derived(primaryPaneForKind("outliner"));

  // invariant-ignore: no-unreasoned-effect -- keeps an active layout on non-utility views, prunes stale browser slots, and syncs BaseWindow hole
  $effect(() => {
    if (!isUtilityView(agentsRoute.current.view) && !timeline.activeLayout) {
      timeline.ensureActiveLayout(fallbackSurface(routeFallback));
    }
    slotRegistry.setSuppressed(!multiplexActive);
    slotRegistry.pruneToPanes(visibleBrowserPaneIds);
    if (browserHole) document.documentElement.dataset.browserHole = "true";
    else delete document.documentElement.dataset.browserHole;
    return () => delete document.documentElement.dataset.browserHole;
  });

  // invariant-ignore: no-unreasoned-effect -- reconciles live browser tabs with the workspace timeline store
  $effect(() => timeline.syncLiveTabs(browserStore.snapshot.tabs));

  let hydratedActiveTab = false;
  let lastSeenActiveTabId: number | null = null;
  // invariant-ignore: no-unreasoned-effect -- reflects browser-initiated tab switches (Cmd+Opt+Arrows, Cmd+1..9, new/closed tab, direct WebContentsView focus) into the active browser pane
  $effect(() => {
    const id = browserStore.snapshot.activeTabId;
    if (id === lastSeenActiveTabId) return;
    lastSeenActiveTabId = id;
    const tab = id !== null ? browserStore.snapshot.tabs.find((t) => t.id === id) : undefined;
    if (!tab) return;
    if (!hydratedActiveTab) {
      hydratedActiveTab = true;
      reconcileHydratedBrowserTab(timeline, browserStore, tab);
      return;
    }
    if (multiplexActive) timeline.syncBrowserActiveTab(tab.uid);
  });

  let lastExternalRouteRev = agentsRoute.rev;
  // invariant-ignore: no-unreasoned-effect -- reflects external route navigations (All-mode thread click, go/gc, re-selecting same thread) into the workspace stage
  $effect(() => {
    const rev = agentsRoute.rev;
    if (rev === lastExternalRouteRev) return;
    const cur = agentsRoute.current;
    if (isUtilityView(cur.view) || cur.view === "browser") {
      lastExternalRouteRev = rev;
      return;
    }
    const surface = surfaceFromRoute(routeFallback);
    if (!surface) return;
    lastExternalRouteRev = rev;
    untrack(() => timeline.openSurface(surface));
  });

  const ensureStage = (): void => {
    if (isUtilityView(agentsRoute.current.view)) agentsRoute.openBrowser();
  };

  const ws = createWorkspaceSurfaceActions({
    timeline,
    browserStore,
    canvasPalette,
    ensureStage,
    openBrowserRoute: () => agentsRoute.openBrowser(),
    getFallbackSurface: () => fallbackSurface(routeFallback),
    onCanvasBoardSelected: (boardId) => (navTargets.canvasBoardId = boardId),
  });

  const timelineHost = createContextTimelineHost({
    timeline,
    getLiveTabs: () => browserStore.snapshot.tabs,
    getAgentThreads: () => agentThreads,
    getOutlinerThreads: () => outlinerThreads,
    getCanvasBoards: () => canvasBoards,
    openBrowserTab: ws.openBrowserTab,
    openRawBrowserTab: (url) => ws.openNewBrowserTab(url),
    openAgentThread: ws.openAgentThread,
    openOutlinerThread: ws.openOutlinerThread,
    openCanvasBoard: ws.openCanvasBoard,
    createCanvasBoard: (title) => canvasBoardsStore.createBoard(title),
    ensureStage,
    syncBrowserTabForSurface: ws.syncBrowserTabForSurface,
  });

  const hostCommands = createHostCommandRouter({
    browserStore,
    onOpenCommandBar: () => {
      timelineHost.mru.closeWorkspace();
      timelineHost.mru.closeTasks();
      mruStore.toggleQuick();
    },
    onToggleSidebar: () => agentsLayout.toggleSidebar(),
    onCloseActive: () => closeActiveWorkspaceItem(timeline, browserStore, multiplexActive),
    onPaneCommand: ws.runPaneCommand,
  });

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (timelineHost.overlayOpen || mruStore.mode !== "closed") return;
    const cmd = matchMultiplexKey(event, isMac);
    if (!cmd) return;
    event.preventDefault();
    event.stopPropagation();
    ws.runPaneCommand(cmd);
  }

  const outlinerPalette = createOutlinerPaletteProvider({
    isActive: () => agentsRoute.current.view === "outliner" || timeline.focusedPane?.surface.kind === "outliner",
  });
  const browserPalette = createBrowserPaletteProvider({
    store: browserStore,
    isBrowserActive: () => agentsRoute.current.view === "browser" || timeline.focusedPane?.surface.kind === "browser",
    onOpenTab: (id) => ws.openBrowserTab(id),
    onNewTab: (url) => timelineHost.palette.openTabForCurrentDestination(url),
    onReopenTab: ws.reopenBrowserTab,
    onOpenExtensions: () => agentsRoute.openExtensions(),
    getDestinationLabel: () => timelineHost.palette.getDestinationLabel(),
  });

  const initialDraft = $derived<AgentDraftSeed | null>(
    navTargets.draft ? { text: navTargets.draft.text, entryTitle: navTargets.draft.title } : null,
  );
  const canvasHostConfig = $derived<CanvasHostConfig>(
    createCanvasHostConfig({
      canvasServer,
      boardId: navTargets.canvasBoardId,
      liveFrames: liveFramesBridge,
      paletteHost: canvasPalette.host,
    }),
  );

  const stageCtx = buildWorkspaceStageContext({
    timeline,
    browserStore,
    slotRegistry,
    canvasPalette,
    canvasBoardsStore,
    getAgentThreads: () => agentThreads,
    getCanvasBoards: () => canvasBoards,
    getOutlinerThreads: () => outlinerThreads,
    getCanvasHostConfig: (boardId) =>
      createCanvasHostConfig({ canvasServer, boardId, liveFrames: liveFramesBridge, paletteHost: canvasPalette.host }),
    isStoreReady: () => storeReady,
    getPrimaryCanvasPaneId: () => primaryCanvasPaneId,
    getPrimaryOutlinerPaneId: () => primaryOutlinerPaneId,
    onSelectCanvasBoard: (boardId) => {
      navTargets.canvasBoardId = boardId;
      canvasPalette.selectBoard(boardId);
    },
    onOpenExtensions: () => agentsRoute.openExtensions(),
    onNewBrowserTabForPane: (paneId) => ws.openNewBrowserTab(undefined, paneId),
    onReopenBrowserTab: ws.reopenBrowserTab,
    onCloseBrowserTab: (id) => browserStore.closeTab(id),
    onSplitDraggingChange: (dragging) => (splitDragging = dragging),
  });

  function handleThreadCreated(environmentId: string, threadId: string): void {
    const pending = navTargets.draft;
    navTargets.thread = { environmentId, threadId };
    const matched = agentThreads.find((a) => a.environmentId === environmentId && a.threadId === threadId);
    timeline.captureNewAgentThread({ environmentId, threadId, title: matched?.title ?? pending?.title ?? threadId });
    timeline.openSurface({ kind: "agent", environmentId, threadId });
    if (!pending) return;
    navTargets.draft = null;
    linkEntryToAgentThread(pending.entryId, environmentId, threadId);
  }

  onMount(() => {
    const disconnectBrowser = browserStore.connect((cmd) => hostCommands[cmd]());
    const stopTimelineClock = timeline.startClock();
    void outlinerStore.init().catch(() => undefined);
    canvasBoardsStore.ensureLoaded();
    void window.sidebar.storeOptions().then((opts) => {
      issuesUrl = httpBaseFromHub(opts.hub);
      canvasServer = opts.canvasServer ?? null;
      storeReady = true;
      void canvasBoardsStore.refresh();
    });
    void window.sidebar.buildInfo().then((info) => (buildInfo = info));
    window.sidebar.onUpdateChanged((pending) => {
      buildInfo = {
        runningSha: buildInfo?.runningSha ?? null,
        stagedSha: pending ? (pending.commit ?? pending.sha) : null,
        ...(pending ? { subject: pending.subject, builtAt: pending.builtAt } : {}),
      };
    });
    window.sidebar.onContextNavigate((target) => {
      navTargets = applyContextOpenTarget(navTargets, target, () => ++navSeq, ws);
    });
    window.sidebar.contextReady();
    const onWindowResize = () => slotRegistry.remeasureAll();
    window.addEventListener("resize", onWindowResize);
    window.addEventListener("keydown", handleWindowKeydown, true);
    return () => {
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("keydown", handleWindowKeydown, true);
      slotRegistry.clear();
      stopTimelineClock();
      disconnectBrowser();
    };
  });
</script>

{#snippet timelineSidebar()}
  <TaskTimelineSidebar
    {timeline}
    {browserStore}
    extensionsActive={extensionsRouteActive}
    {focusedSurfaceKey}
    {visibleSurfaceKeys}
    {outlinerThreads}
    {agentThreads}
    {canvasBoards}
    onSelectTab={ws.openBrowserTab}
    onNewTab={(url?: string) => ws.openNewBrowserTab(url)}
    onCloseTab={(id: number) => browserStore.closeTab(id)}
    onOpenExtensions={() => agentsRoute.openExtensions()}
    onOpenOutlinerThread={ws.openOutlinerThread}
    onCreateOutlinerThread={timelineHost.createOutlinerForTask}
    onCreateCanvasBoard={timelineHost.createCanvasForTask}
    onOpenAgentThread={ws.openAgentThread}
    onOpenCanvasBoard={ws.openCanvasBoard}
    onSplitSurface={ws.splitWithSurface}
    onSwitchTask={timelineHost.switchTaskAndRestore}
    onPromoteOutlinerTask={timelineHost.promoteOutlinerTask}
  />
{/snippet}

<div
  class="relative flex h-screen w-screen overflow-clip {browserHole
    ? 'bg-transparent'
    : 'bg-background'} text-foreground"
>
  <div class="min-w-0 flex-1">
    <AgentsView
      embedded={true}
      {copyStore}
      defaultSshPeers={["neutron"]}
      {issuesUrl}
      {buildInfo}
      initialThread={navTargets.thread}
      {initialDraft}
      initialIssues={navTargets.issues}
      initialOutliner={navTargets.outlinerSeq}
      initialCanvas={navTargets.canvasSeq}
      initialBrowser={navTargets.browserSeq}
      initialExtensions={navTargets.extensionsSeq}
      sidebarBody={timeline.sidebarMode === "timeline" ? timelineSidebar : undefined}
      stageActive={multiplexActive}
      stageTransparent={browserHole}
      paletteProviders={[outlinerPalette, canvasPalette.provider, browserPalette, timelineHost.palette.provider]}
      paletteDestination={timelineHost.palette.destinationHost}
      onMruStep={(delta) => timelineHost.stepWorkspace(delta, focusedSurfaceKey)}
      onCaptureScreenshot={() => window.sidebar.reviewCapture()}
      onThreadCreated={handleThreadCreated}
      onRestartToUpdate={() => window.sidebar.restartToUpdate()}
      fetchLinkTitle={(url) => window.sidebar.linkTitle(url)}
      fetchLinkIcon={(url) => window.sidebar.linkIcon(url)}
    >
      {#snippet sidebarNavExtra()}
        <TimelineNavControls
          {timeline}
          {browserStore}
          browserActive={browserPaneFocused}
          extensionsActive={extensionsRouteActive}
          onSelectTab={(id: number) => ws.openBrowserTab(id)}
          onNewTab={() => ws.openNewBrowserTab()}
          onCloseTab={(id: number) => browserStore.closeTab(id)}
          onOpenExtensions={() => agentsRoute.openExtensions()}
          onSplitRight={() => ws.runPaneCommand("pane-split-right")}
          onToggleOutlinerSplit={() => ws.toggleOutlinerSplit(outlinerThreads[0]?.id ?? null)}
        />
      {/snippet}
      {#snippet stage({ overlayBlocking })}
        {#if activeLayout}
          <WorkspaceStage
            layout={activeLayout}
            overlayBlocking={overlayBlocking || timelineHost.overlayOpen || splitDragging}
            ctx={stageCtx}
          />
        {/if}
      {/snippet}
      {#snippet outliner({ active })}
        <EmbeddedOutliner {active} targetThread={navTargets.outlinerThread} />
      {/snippet}
      {#snippet canvas({ active })}
        {#if storeReady}
          <EmbeddedCanvas {active} hostConfig={canvasHostConfig} onActiveChange={canvasPalette.setActive} />
        {/if}
      {/snippet}
      {#snippet browserHeader()}
        <BrowserHeader store={browserStore} onOpenExtensions={() => agentsRoute.openExtensions()} />
      {/snippet}
      {#snippet browser({ active, overlayBlocking })}
        <BrowserViewport
          store={browserStore}
          {active}
          overlayBlocking={overlayBlocking || timelineHost.overlayOpen}
          paneId="__fallback_browser__"
          {slotRegistry}
          onNewTab={() => ws.openNewBrowserTab()}
          onReopenTab={ws.reopenBrowserTab}
          onCloseActiveTab={() => {
            const id = browserStore.snapshot.activeTabId;
            if (id !== null) browserStore.closeTab(id);
          }}
        />
      {/snippet}
      {#snippet extensionsHeader()}
        <BrowserExtensionsHeader store={browserStore} onOpenUrl={(url: string) => ws.openNewBrowserTab(url)} />
      {/snippet}
      {#snippet extensions()}
        <BrowserExtensionsView store={browserStore} onOpenBrowser={() => agentsRoute.openBrowser()} />
      {/snippet}
    </AgentsView>
  </div>
  <TimelineOverlays
    {timeline}
    mru={timelineHost.mru}
    liveTabs={browserStore.snapshot.tabs}
    currentWorkspaceKey={focusedSurfaceKey}
    onSwitchTask={timelineHost.switchTaskAndRestore}
    onSelectWorkspaceItem={timelineHost.selectWorkspaceItem}
  />
  <BrowserOverlayLayer store={browserStore} />
  <DevOverlay
    app="agents"
    transport={reviewTransport}
    anchor={browserHole ? "bottom-left" : "bottom-right"}
    offset={{ x: 16, y: browserHole ? 14 : 56 }}
  />
</div>

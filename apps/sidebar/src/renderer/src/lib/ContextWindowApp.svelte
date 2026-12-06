<script lang="ts">
  // Primary Context window (#context, main/context-window.ts): mounts the Context shell on the
  // same Electron process and LiveStore as the Sidebar strip, with local t3@0.1.13 + neutron SSH,
  // embedded Outliner, embedded Browser, and embedded native Canvas.
  import { onMount } from "svelte";
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import {
    agentsLayout,
    agentsRoute,
    agentThreadSummaries,
    AgentsView,
    mruStore,
    type AgentDraftSeed,
    type AgentIssuesTarget,
    type AgentThreadRef,
  } from "@context/agents";
  import type { CanvasHostConfig, LiveAppFrameBridge } from "@context/canvas-web/host";
  import type { BrowserHostCommand } from "$shared/browser-ipc";
  import type { BuildInfo, ContextOpenTarget } from "$shared/ipc";
  import { titleOf, type Id } from "$shared/model";
  import { BrowserStore } from "./browser/browser.svelte";
  import { createBrowserPaletteProvider } from "./browser/palette";
  import BrowserExtensionsHeader from "./browser/BrowserExtensionsHeader.svelte";
  import BrowserExtensionsView from "./browser/BrowserExtensionsView.svelte";
  import BrowserHeader from "./browser/BrowserHeader.svelte";
  import BrowserViewport from "./browser/BrowserViewport.svelte";
  import BrowserOverlayLayer from "./browser/overlay/BrowserOverlayLayer.svelte";
  import { createCanvasPaletteBridge } from "./canvas-palette-provider";
  import { copyStore } from "./copy";
  import EmbeddedCanvas from "./EmbeddedCanvas.svelte";
  import EmbeddedOutliner from "./EmbeddedOutliner.svelte";
  import { createOutlinerPaletteProvider } from "./outliner-palette-provider";
  import { createSidebarReviewTransport } from "./review";
  import { store as outlinerStore } from "./store.svelte";
  import { createContextTimelineHost } from "./timeline/host.svelte";
  import TaskOutlinerDock from "./timeline/TaskOutlinerDock.svelte";
  import TaskTimelineSidebar from "./timeline/TaskTimelineSidebar.svelte";
  import TimelineNavControls from "./timeline/TimelineNavControls.svelte";
  import TimelineOverlays from "./timeline/TimelineOverlays.svelte";
  import { TimelineStore } from "./timeline/store.svelte";
  import { agentLinkKey, type OutlinerThreadOption, type TimelineTask } from "./timeline/types";
  import { agentWorkspaceKey, tabWorkspaceKey } from "./timeline/workspace";
  import { track } from "./track";

  const reviewTransport = createSidebarReviewTransport();
  setCopyStore(copyStore);

  document.title = "Context";
  if (navigator.userAgent.includes("Mac")) {
    document.documentElement.dataset.titlebar = "mac";
  }

  let targetThread = $state<AgentThreadRef | null>(null);
  let targetIssues = $state<AgentIssuesTarget | null>(null);
  let targetOutlinerSeq = $state<number | null>(null);
  let targetOutlinerThread = $state<{ id: Id; seq: number } | null>(null);
  let targetCanvasSeq = $state<number | null>(null);
  let targetCanvasBoardId = $state<string | undefined>(undefined);
  let targetBrowserSeq = $state<number | null>(null);
  let targetExtensionsSeq = $state<number | null>(null);
  let draftFor = $state<{ readonly entryId: Id; readonly title: string; readonly text: string } | null>(null);
  let issuesUrl = $state("");
  let canvasServer = $state<string | null>(null);
  let storeReady = $state(false);
  let buildInfo = $state<BuildInfo | null>(null);
  let outlinerNavSeq = 0;
  let canvasNavSeq = 0;
  let browserNavSeq = 0;
  let extensionsNavSeq = 0;

  let dockTargetThread = $state<{ id: Id; seq: number } | null>(null);
  let dockNavSeq = 0;
  let lastDockThreadId: string | null = null;

  const browserStore = new BrowserStore();
  const timeline = new TimelineStore();
  const browserRouteActive = $derived(agentsRoute.current.view === "browser");
  const outlinerRouteActive = $derived(agentsRoute.current.view === "outliner");
  const browserHole = $derived(browserRouteActive && browserStore.snapshot.activeTabId !== null);
  const extensionsRouteActive = $derived(agentsRoute.current.view === "extensions");
  const dockVisible = $derived(timeline.dockOpen && !outlinerRouteActive);
  const agentThreads = $derived(agentThreadSummaries());
  const activeAgentKey = $derived(
    agentsRoute.current.view === "thread" && agentsRoute.current.environmentId && agentsRoute.current.threadId
      ? agentLinkKey(agentsRoute.current.environmentId, agentsRoute.current.threadId)
      : null,
  );
  const currentWorkspaceKey = $derived.by<string | null>(() => {
    if (browserRouteActive && browserStore.activeTab) return tabWorkspaceKey(browserStore.activeTab.uid);
    if (agentsRoute.current.view === "thread" && agentsRoute.current.environmentId && agentsRoute.current.threadId) {
      return agentWorkspaceKey(agentsRoute.current.environmentId, agentsRoute.current.threadId);
    }
    return null;
  });
  const outlinerThreads = $derived.by<readonly OutlinerThreadOption[]>(() => {
    track(outlinerStore.rev);
    if (!outlinerStore.ready) return [];
    const hidden = outlinerStore.model.privacy.scope(outlinerStore.model);
    return outlinerStore.model
      .threads()
      .filter((t) => !hidden.has(t.id) && t.state !== "resolved")
      .map((t) => ({ id: t.id, title: titleOf(t) }));
  });

  // invariant-ignore: no-unreasoned-effect -- syncs document.documentElement.dataset.browserHole so the BaseWindow shellView punches a transparent viewport hole over live browser tabs
  $effect(() => {
    if (browserHole) document.documentElement.dataset.browserHole = "true";
    else delete document.documentElement.dataset.browserHole;
    return () => {
      delete document.documentElement.dataset.browserHole;
    };
  });

  // invariant-ignore: no-unreasoned-effect -- reconciles live browser tabs with the task timeline store (auto-capture and closed-tab snapshots)
  $effect(() => {
    timeline.syncLiveTabs(browserStore.snapshot.tabs);
  });

  // invariant-ignore: no-unreasoned-effect -- forwards task outliner thread selection into the Outliner side pane
  $effect(() => {
    const id = timeline.dockThreadId;
    if (!id || id === lastDockThreadId) return;
    lastDockThreadId = id;
    dockTargetThread = { id, seq: ++dockNavSeq };
  });

  function openBrowserTab(id: number): void {
    browserStore.selectTab(id);
    agentsRoute.openBrowser();
    timelineHost.recordBrowserTabFocus(id);
  }

  function openNewBrowserTab(url?: string): void {
    agentsRoute.openBrowser();
    void browserStore.openTab(url);
  }

  function reopenBrowserTab(): void {
    agentsRoute.openBrowser();
    void browserStore.reopenTab();
  }

  function closeBrowserTab(id: number): void {
    browserStore.closeTab(id);
  }

  function openExtensionsView(): void {
    agentsRoute.openExtensions();
  }

  function openOutlinerInDock(threadId: string): void {
    timeline.openOutlinerThreadInDock(threadId);
    lastDockThreadId = threadId;
    dockTargetThread = { id: threadId, seq: ++dockNavSeq };
    timelineHost.recordOutlinerFocus(threadId);
  }

  function openAgentFromTimeline(environmentId: string, threadId: string): void {
    agentsRoute.openThread(environmentId, threadId);
    timelineHost.recordAgentFocus(environmentId, threadId);
  }

  const timelineHost = createContextTimelineHost({
    timeline,
    getLiveTabs: () => browserStore.snapshot.tabs,
    getAgentThreads: () => agentThreads,
    getOutlinerThreads: () => outlinerThreads,
    openBrowserTab,
    openRawBrowserTab: openNewBrowserTab,
    openAgentThread: openAgentFromTimeline,
    openDockThread: openOutlinerInDock,
  });

  function dispatchMruKey(shiftKey: boolean): void {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", ctrlKey: true, shiftKey, bubbles: true }));
  }

  const HOST_COMMAND_MAP: Readonly<Record<BrowserHostCommand, () => void>> = {
    "open-command-bar": () => {
      timelineHost.mru.closeWorkspace();
      timelineHost.mru.closeTasks();
      mruStore.toggleQuick();
    },
    "toggle-sidebar": () => agentsLayout.toggleSidebar(),
    "focus-address": () => browserStore.focusAddress(),
    "toggle-find": () => browserStore.toggleFind(true),
    "find-next": () => browserStore.findStep(true),
    "find-prev": () => browserStore.findStep(false),
    "find-use-selection": () => void browserStore.useSelectionForFind(),
    "url-copied": () => browserStore.markUrlCopied(),
    "open-downloads": () =>
      browserStore.openOverlay("downloads", { x: window.innerWidth - 120, y: 12, width: 28, height: 28 }),
    "mru-next": () => dispatchMruKey(false),
    "mru-prev": () => dispatchMruKey(true),
    "toggle-pin": () => undefined,
  };

  function handleBrowserHostCommand(cmd: BrowserHostCommand): void {
    HOST_COMMAND_MAP[cmd]();
  }

  const outlinerPalette = createOutlinerPaletteProvider({
    isActive: () => agentsRoute.current.view === "outliner",
  });

  const browserPalette = createBrowserPaletteProvider({
    store: browserStore,
    isBrowserActive: () => agentsRoute.current.view === "browser",
    onOpenTab: openBrowserTab,
    onNewTab: (url) => timelineHost.palette.openTabForCurrentDestination(url),
    onReopenTab: reopenBrowserTab,
    onOpenExtensions: openExtensionsView,
    getDestinationLabel: () => timelineHost.palette.getDestinationLabel(),
  });

  const initialDraft = $derived<AgentDraftSeed | null>(
    draftFor ? { text: draftFor.text, entryTitle: draftFor.title } : null,
  );

  const liveFramesBridge: LiveAppFrameBridge = {
    syncFrames: (specs) => window.sidebar.canvasFramesSync([...specs]),
    onFrameVideo: (cb) => window.sidebar.onCanvasFrameVideo(cb),
    onFrameStatus: (cb) => window.sidebar.onCanvasFrameStatus(cb),
    sendInput: (frameId, event) => window.sidebar.canvasFramesInput(frameId, event),
    reload: (frameId) => window.sidebar.canvasFramesReload(frameId),
    captureSnapshot: (frameId) => window.sidebar.canvasFramesSnapshot(frameId),
    inspectDesign: (frameId) => window.sidebar.canvasFramesInspect(frameId),
    disposeAll: () => window.sidebar.canvasFramesDispose(),
  };

  const canvasPalette = createCanvasPaletteBridge({
    copyStore,
    openQuickPalette: () => mruStore.toggleQuick(),
    onOpenBoard: (boardId) => {
      targetThread = null;
      draftFor = null;
      targetIssues = null;
      targetOutlinerSeq = null;
      targetCanvasBoardId = boardId;
      targetCanvasSeq = ++canvasNavSeq;
    },
  });

  const canvasHostConfig = $derived<CanvasHostConfig>({
    apiBaseUrl: "/canvas-proxy",
    ...(canvasServer ? { wsBaseUrl: canvasServer.replace(/^http/i, "ws") } : {}),
    fontsBaseUrl: "/assets/fonts",
    fallbackFontsBaseUrl: "/assets/fallback-fonts",
    syncUrl: false,
    ...(targetCanvasBoardId ? { initialBoardId: targetCanvasBoardId } : {}),
    embedded: true,
    liveFrames: liveFramesBridge,
    paletteHost: canvasPalette.host,
  });

  function httpBaseFromHub(hub: string | null): string {
    if (!hub) return "http://127.0.0.1:9330";
    return hub
      .replace(/^ws/i, "http")
      .replace(/\/sync\/?$/i, "")
      .replace(/\/+$/, "");
  }

  function handleThreadCreated(environmentId: string, threadId: string): void {
    const pending = draftFor;
    targetThread = { environmentId, threadId };
    const matched = agentThreads.find((a) => a.environmentId === environmentId && a.threadId === threadId);
    timeline.captureNewAgentThread({
      environmentId,
      threadId,
      title: matched?.title ?? pending?.title ?? threadId,
    });
    if (!pending) return;
    draftFor = null;
    // LiveStore is only needed when linking a newly spawned thread back to a Sidebar entry.
    void Promise.all([import("./store.svelte"), import("./actions")])
      .then(async ([{ store }, { linkAgent }]) => {
        await store.init();
        await linkAgent(pending.entryId, { environmentId, threadId });
      })
      .catch(() => undefined);
  }

  function resetNavTargets(): void {
    targetThread = null;
    draftFor = null;
    targetIssues = null;
    targetOutlinerSeq = null;
    targetCanvasSeq = null;
    targetBrowserSeq = null;
    targetExtensionsSeq = null;
  }

  function handleSurfaceNavigate(target: ContextOpenTarget): void {
    if (target.kind === "outliner") {
      const seq = ++outlinerNavSeq;
      targetOutlinerSeq = seq;
      if (target.threadId) targetOutlinerThread = { id: target.threadId, seq };
    } else if (target.kind === "canvas") {
      if (target.boardId) targetCanvasBoardId = target.boardId;
      targetCanvasSeq = ++canvasNavSeq;
    } else if (target.kind === "browser") {
      targetBrowserSeq = ++browserNavSeq;
      if (target.url) void browserStore.openTab(target.url);
    } else if (target.kind === "extensions") {
      targetExtensionsSeq = ++extensionsNavSeq;
    }
  }

  function handleContextNavigate(target: ContextOpenTarget): void {
    resetNavTargets();
    if (target.kind === "thread") {
      targetThread = { environmentId: target.environmentId, threadId: target.threadId };
    } else if (target.kind === "draft") {
      draftFor = { entryId: target.entryId, title: target.title, text: target.text };
    } else if (target.kind === "issues") {
      targetIssues = {
        ...(target.tab ? { tab: target.tab } : {}),
        ...(target.issueId ? { issueId: target.issueId } : {}),
      };
    } else {
      handleSurfaceNavigate(target);
    }
  }

  onMount(() => {
    const disconnectBrowser = browserStore.connect(handleBrowserHostCommand);
    const stopTimelineClock = timeline.startClock();
    if (timeline.sidebarMode === "timeline" || timeline.dockOpen) {
      void outlinerStore.init().catch(() => undefined);
    }
    void window.sidebar.storeOptions().then((opts) => {
      issuesUrl = httpBaseFromHub(opts.hub);
      canvasServer = opts.canvasServer ?? null;
      storeReady = true;
    });
    void window.sidebar.buildInfo().then((info) => {
      buildInfo = info;
    });
    window.sidebar.onUpdateChanged((pending) => {
      buildInfo = {
        runningSha: buildInfo?.runningSha ?? null,
        stagedSha: pending ? (pending.commit ?? pending.sha) : null,
        ...(pending ? { subject: pending.subject, builtAt: pending.builtAt } : {}),
      };
    });
    window.sidebar.onContextNavigate(handleContextNavigate);
    window.sidebar.contextReady();
    return () => {
      stopTimelineClock();
      disconnectBrowser();
    };
  });
</script>

{#snippet timelineSidebar()}
  <TaskTimelineSidebar
    {timeline}
    {browserStore}
    browserActive={browserRouteActive}
    extensionsActive={extensionsRouteActive}
    {activeAgentKey}
    {outlinerThreads}
    {agentThreads}
    onSelectTab={openBrowserTab}
    onNewTab={openNewBrowserTab}
    onCloseTab={closeBrowserTab}
    onOpenExtensions={openExtensionsView}
    onOpenOutlinerThread={openOutlinerInDock}
    onCreateOutlinerThread={timelineHost.createOutlinerForTask}
    onOpenAgentThread={openAgentFromTimeline}
    onSwitchTask={timelineHost.switchTaskAndRestore}
    onPromoteOutlinerTask={timelineHost.promoteOutlinerTask}
  />
{/snippet}

<div
  class="relative flex h-screen w-screen overflow-hidden {browserHole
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
      initialThread={targetThread}
      {initialDraft}
      initialIssues={targetIssues}
      initialOutliner={targetOutlinerSeq}
      initialCanvas={targetCanvasSeq}
      initialBrowser={targetBrowserSeq}
      initialExtensions={targetExtensionsSeq}
      sidebarBody={timeline.sidebarMode === "timeline" ? timelineSidebar : undefined}
      paletteProviders={[outlinerPalette, canvasPalette.provider, browserPalette, timelineHost.palette.provider]}
      paletteDestination={timelineHost.palette.destinationHost}
      onMruStep={(delta) => timelineHost.stepWorkspace(delta, currentWorkspaceKey)}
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
          browserActive={browserRouteActive}
          extensionsActive={extensionsRouteActive}
          onSelectTab={openBrowserTab}
          onNewTab={() => openNewBrowserTab()}
          onCloseTab={closeBrowserTab}
          onOpenExtensions={openExtensionsView}
        />
      {/snippet}
      {#snippet outliner({ active })}
        {#if active || !dockVisible}
          <EmbeddedOutliner {active} targetThread={targetOutlinerThread} />
        {/if}
      {/snippet}
      {#snippet canvas({ active })}
        {#if storeReady}
          <EmbeddedCanvas {active} hostConfig={canvasHostConfig} onActiveChange={canvasPalette.setActive} />
        {/if}
      {/snippet}
      {#snippet browserHeader()}
        <BrowserHeader store={browserStore} onOpenExtensions={openExtensionsView} />
      {/snippet}
      {#snippet browser({ active, overlayBlocking })}
        <BrowserViewport
          store={browserStore}
          {active}
          overlayBlocking={overlayBlocking || timelineHost.overlayOpen}
          onNewTab={() => openNewBrowserTab()}
          onReopenTab={reopenBrowserTab}
          onCloseActiveTab={() => {
            const id = browserStore.snapshot.activeTabId;
            if (id !== null) closeBrowserTab(id);
          }}
        />
      {/snippet}
      {#snippet extensionsHeader()}
        <BrowserExtensionsHeader store={browserStore} onOpenUrl={(url: string) => openNewBrowserTab(url)} />
      {/snippet}
      {#snippet extensions()}
        <BrowserExtensionsView store={browserStore} onOpenBrowser={() => agentsRoute.openBrowser()} />
      {/snippet}
    </AgentsView>
  </div>
  {#if dockVisible}
    <TaskOutlinerDock
      width={timeline.dockWidth}
      activeTask={timeline.activeTask}
      selectedThreadId={timeline.dockThreadId}
      targetThread={dockTargetThread}
      onSelectThread={openOutlinerInDock}
      onCreateNotesForTask={(task: TimelineTask) => void timelineHost.createOutlinerForTask(task.id, task.name)}
      onResize={(w: number) => timeline.setDockWidth(w)}
      onClose={() => timeline.setDockOpen(false)}
    />
  {/if}
  <TimelineOverlays
    {timeline}
    mru={timelineHost.mru}
    liveTabs={browserStore.snapshot.tabs}
    {currentWorkspaceKey}
    onSwitchTask={timelineHost.switchTaskAndRestore}
    onSelectWorkspaceItem={timelineHost.selectWorkspaceItem}
  />
  <BrowserOverlayLayer store={browserStore} />
  <DevOverlay
    app="agents"
    transport={reviewTransport}
    anchor={browserRouteActive ? "bottom-left" : "bottom-right"}
    offset={{ x: 16, y: browserRouteActive ? 14 : 56 }}
  />
</div>

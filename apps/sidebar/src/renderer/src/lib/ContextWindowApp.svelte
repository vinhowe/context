<script lang="ts">
  // Primary Context window (#context, main/context-window.ts): mounts the Context shell on the
  // same Electron process and LiveStore as the Sidebar strip, with local t3@0.1.13 + neutron SSH,
  // embedded Outliner, embedded Browser, and embedded native Canvas.
  import { onMount } from "svelte";
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import {
    agentsLayout,
    agentsRoute,
    AgentsView,
    mruStore,
    type AgentDraftSeed,
    type AgentIssuesTarget,
    type AgentThreadRef,
  } from "@context/agents";
  import type { CanvasHostConfig, LiveAppFrameBridge } from "@context/canvas-web/host";
  import type { BrowserHostCommand } from "$shared/browser-ipc";
  import type { BuildInfo, ContextOpenTarget } from "$shared/ipc";
  import type { Id } from "$shared/model";
  import { BrowserStore } from "./browser/browser.svelte";
  import { createBrowserPaletteProvider } from "./browser/palette";
  import BrowserExtensionsHeader from "./browser/BrowserExtensionsHeader.svelte";
  import BrowserExtensionsView from "./browser/BrowserExtensionsView.svelte";
  import BrowserHeader from "./browser/BrowserHeader.svelte";
  import BrowserSidebarTabs from "./browser/BrowserSidebarTabs.svelte";
  import BrowserViewport from "./browser/BrowserViewport.svelte";
  import BrowserOverlayLayer from "./browser/overlay/BrowserOverlayLayer.svelte";
  import { createCanvasPaletteBridge } from "./canvas-palette-provider";
  import { copyStore } from "./copy";
  import EmbeddedCanvas from "./EmbeddedCanvas.svelte";
  import EmbeddedOutliner from "./EmbeddedOutliner.svelte";
  import { createOutlinerPaletteProvider } from "./outliner-palette-provider";
  import { createSidebarReviewTransport } from "./review";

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

  const browserStore = new BrowserStore();
  const browserRouteActive = $derived(agentsRoute.current.view === "browser");
  const browserHole = $derived(browserRouteActive && browserStore.snapshot.activeTabId !== null);
  const extensionsRouteActive = $derived(agentsRoute.current.view === "extensions");

  // invariant-ignore: no-unreasoned-effect -- syncs document.documentElement.dataset.browserHole so the BaseWindow shellView punches a transparent viewport hole over live browser tabs
  $effect(() => {
    if (browserHole) document.documentElement.dataset.browserHole = "true";
    else delete document.documentElement.dataset.browserHole;
    return () => {
      delete document.documentElement.dataset.browserHole;
    };
  });

  function openBrowserTab(id: number): void {
    browserStore.selectTab(id);
    agentsRoute.openBrowser();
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

  function dispatchMruKey(shiftKey: boolean): void {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", ctrlKey: true, shiftKey, bubbles: true }));
  }

  const HOST_COMMAND_MAP: Readonly<Record<BrowserHostCommand, () => void>> = {
    "open-command-bar": () => mruStore.toggleQuick(),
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
    onNewTab: openNewBrowserTab,
    onReopenTab: reopenBrowserTab,
    onOpenExtensions: openExtensionsView,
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
    return () => disconnectBrowser();
  });
</script>

<div
  class="relative h-screen w-screen overflow-hidden {browserHole ? 'bg-transparent' : 'bg-background'} text-foreground"
>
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
    paletteProviders={[outlinerPalette, canvasPalette.provider, browserPalette]}
    onCaptureScreenshot={() => window.sidebar.reviewCapture()}
    onThreadCreated={handleThreadCreated}
    onRestartToUpdate={() => window.sidebar.restartToUpdate()}
    fetchLinkTitle={(url) => window.sidebar.linkTitle(url)}
    fetchLinkIcon={(url) => window.sidebar.linkIcon(url)}
  >
    {#snippet sidebarNavExtra()}
      <BrowserSidebarTabs
        store={browserStore}
        browserActive={browserRouteActive}
        extensionsActive={extensionsRouteActive}
        onSelectTab={openBrowserTab}
        onNewTab={() => openNewBrowserTab()}
        onCloseTab={closeBrowserTab}
        onOpenExtensions={openExtensionsView}
      />
    {/snippet}
    {#snippet outliner({ active })}
      <EmbeddedOutliner {active} targetThread={targetOutlinerThread} />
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
        {overlayBlocking}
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
  <BrowserOverlayLayer store={browserStore} />
  <DevOverlay
    app="agents"
    transport={reviewTransport}
    anchor={browserRouteActive ? "bottom-left" : "bottom-right"}
    offset={{ x: 16, y: browserRouteActive ? 14 : 56 }}
  />
</div>

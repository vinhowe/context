<script lang="ts">
  // Primary Context window (#context, main/context-window.ts): mounts the Context shell on the
  // same Electron process and LiveStore as the Sidebar strip, with a multi-pane workspace
  // multiplexer spanning embedded Chrome, Agent threads, Outliner, and native WebGPU Canvas.
  import { onMount, tick, untrack } from "svelte";
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import { watch } from "@context/ui";
  import { hasBlockingModal } from "@context/ui/keys";
  import {
    agentsEnvironmentId,
    agentsLayout,
    agentsRoute,
    agentSidebarSections,
    agentTerminalSummaries,
    agentThreadSummaries,
    agentUsageLimits,
    AgentsView,
    createAgentNotificationTracker,
    mruStore,
    notificationPrefs,
    refreshAgentUsageLimits,
    rollupAgentStatuses,
    seedLocalVisitBaselines,
    type AgentDraftSeed,
    type NewThreadChoice,
  } from "@context/agents";
  import { getCanvasMemoryStats, type CanvasHostConfig } from "@context/canvas-web/host";
  import { BROWSER_PARTITION, taskBrowserPartition } from "$shared/browser-ipc";
  import type { BuildInfo } from "$shared/ipc";
  import { formatMemKb, type ShellSurfaceItem } from "$shared/task-manager";
  import { BrowserStore } from "./browser/browser.svelte";
  import { BrowserPaneSlotRegistry } from "./browser/pane-slots";
  import { createBrowserPaletteProvider } from "./browser/palette";
  import BrowserExtensionsHeader from "./browser/BrowserExtensionsHeader.svelte";
  import BrowserExtensionsView from "./browser/BrowserExtensionsView.svelte";
  import BrowserHeader from "./browser/BrowserHeader.svelte";
  import BrowserViewport from "./browser/BrowserViewport.svelte";
  import BrowserOverlayLayer from "./browser/overlay/BrowserOverlayLayer.svelte";
  import { CanvasBoardsStore } from "./canvas-boards.svelte";
  import { createCanvasPaletteBridge } from "./canvas-palette-provider";
  import { copyPlain, copyStore } from "./copy";
  import EmbeddedCanvas from "./EmbeddedCanvas.svelte";
  import EmbeddedOutliner from "./EmbeddedOutliner.svelte";
  import { createOutlinerPaletteProvider } from "./outliner-palette-provider";
  import { privacyContext } from "./privacy-context.svelte";
  import { createSidebarReviewTransport } from "./review";
  import { store as outlinerStore } from "./store.svelte";
  import {
    hasLiveBrowserHoleInLayout,
    listLeaves,
    primaryPaneIdForKind,
    visibleBrowserPaneIdsForLayout,
    visibleSurfaceKeysForLayout,
  } from "./timeline/layout";
  import {
    closeActiveWorkspaceItem,
    createHostCommandRouter,
    handleBrowserTabEvent,
    reconcileHydratedBrowserState,
  } from "./timeline/browser-bridge";
  import {
    activeUnlockedPrivateRoots,
    buildTaskAgentRollups,
    hiddenSurfacesForInactivePrivateTasks,
    privateTabUidsInState,
  } from "./timeline/privacy";
  import { fallbackLayoutForTask } from "./timeline/splits";
  import { TimelineStore } from "./timeline/store.svelte";
  import { resolveTaskAgentDefaults } from "./timeline/task-defaults";
  import { getWorkspaceTerminalLaunchPlan } from "./timeline/terminal-actions";
  import { createTerminalPaletteProvider } from "./timeline/terminal-palette";
  import { agentLinkKey, isTaskBrowserScoped, isTaskPrivate, terminalLinkKey } from "./timeline/types";
  import {
    applyContextOpenTarget,
    attachContextWindowListeners,
    computeFocusedSurfaceKey,
    createCanvasHostConfig,
    createLiveFramesBridge,
    emptyNavTargets,
    httpBaseFromHub,
    isUtilityView,
    linkEntryToAgentThread,
    listHiddenOutlinerThreads,
    listVisibleOutlinerThreads,
    mergePendingUpdate,
    setWorkspaceController,
    stageSurfaceIntent,
    WorkspaceController,
    type NavTargetState,
    type RouteFallbackDeps,
  } from "./timeline/workspace-controller.svelte";
  import AllWorkspaceSidebar from "./timeline/AllWorkspaceSidebar.svelte";
  import MruSwitcher from "./timeline/MruSwitcher.svelte";
  import TaskTimelineSidebar from "./timeline/TaskTimelineSidebar.svelte";
  import TimelineNavControls from "./timeline/TimelineNavControls.svelte";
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
  let sidebarDragging = $state(false);
  let outlinerSecret = $state(false);
  let navSeq = 0;

  const browserStore = new BrowserStore();
  const slotRegistry = new BrowserPaneSlotRegistry(browserStore);
  const timeline = new TimelineStore();
  const canvasBoardsStore = new CanvasBoardsStore();
  const liveFramesBridge = createLiveFramesBridge();
  // Kick off IndexedDB load + hub sync immediately rather than waiting for onMount.
  void outlinerStore.init().catch(() => undefined);
  const agentNotificationTracker = createAgentNotificationTracker();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- non-reactive IPC dedupe bookkeeping mutated inside untrack
  const activeNotifiedKeys = new Set<string>();
  let lastDismissedAgentKey: string | null = null;
  let windowFocused = $state(typeof document === "undefined" ? true : document.hasFocus());

  const hiddenSurfaces = $derived(hiddenSurfacesForInactivePrivateTasks(timeline.state));

  function dismissAgentNotification(key: string, title?: string): void {
    activeNotifiedKeys.delete(key);
    const resolvedTitle = title ?? agentThreads.find((t) => t.key === key)?.title;
    window.sidebar.contextNotifyDismiss(key, resolvedTitle);
  }

  const canvasPalette = createCanvasPaletteBridge({
    copyStore,
    openQuickPalette: () => mruStore.toggleQuick(),
    onOpenBoard: (boardId, split) => ctrl.openCanvasBoard(boardId, split),
    onCanvasBoardChanged: (boardId) => {
      const layout = timeline.activeLayout;
      if (!layout) return;
      const paneId = primaryPaneIdForKind(layout, "canvas");
      if (!paneId) return;
      const leaf = listLeaves(layout.root).find((l) => l.id === paneId);
      if (leaf?.surface.kind === "canvas" && leaf.surface.boardId === boardId) return;
      ctrl.openCanvasBoard(boardId, false);
    },
    getHiddenBoardIds: () => hiddenSurfaces.boards,
  });

  const activeLayout = $derived(timeline.activeLayout);
  const multiplexActive = $derived(Boolean(activeLayout) && !isUtilityView(agentsRoute.current.view));
  const extensionsRouteActive = $derived(agentsRoute.current.view === "extensions");
  const rawAgentSections = $derived(agentSidebarSections());
  const rawAgentThreads = $derived(agentThreadSummaries());
  const rawTerminals = $derived(agentTerminalSummaries());
  const rawLiveTabs = $derived(browserStore.snapshot.tabs);

  const unlockedPrivateRoots = $derived(
    outlinerStore.ready ? activeUnlockedPrivateRoots(timeline.state, outlinerStore.model) : [],
  );
  const outlinerThreads = $derived(listVisibleOutlinerThreads(outlinerStore, unlockedPrivateRoots));
  const hiddenOutlinerThreads = $derived(listHiddenOutlinerThreads(outlinerStore, unlockedPrivateRoots));
  const rawCanvasBoards = $derived.by(() => {
    const live = canvasPalette.getBoards();
    if (live.length === 0) return canvasBoardsStore.boards;
    const updatedById = new Map(canvasBoardsStore.boards.map((b) => [b.id, b.updatedAtMs]));
    return live.map((b) => {
      const updatedAtMs = updatedById.get(b.id);
      return updatedAtMs !== undefined ? { ...b, updatedAtMs } : b;
    });
  });

  // Fail-closed surface lists: inactive private-task surfaces are stripped by default.
  // Only internal reconcilers, baseline seeding, and non-leaky task urgency rollups should touch `raw*`.
  const taskAgentRollups = $derived(
    buildTaskAgentRollups(
      timeline.state,
      new Map(rawAgentThreads.map((t) => [t.key, t.status ?? "idle"])),
      rollupAgentStatuses,
    ),
  );
  const liveTabs = $derived(rawLiveTabs.filter((t) => !hiddenSurfaces.tabs.has(t.uid)));
  const agentSections = $derived(
    hiddenSurfaces.agents.size === 0
      ? rawAgentSections
      : rawAgentSections.map((machine) => ({
          ...machine,
          projects: machine.projects.map((project) => ({
            ...project,
            threads: project.threads.filter(
              (t) => !hiddenSurfaces.agents.has(agentLinkKey(t.environmentId, t.threadId)),
            ),
            archivedThreads: project.archivedThreads.filter(
              (t) => !hiddenSurfaces.agents.has(agentLinkKey(t.environmentId, t.threadId)),
            ),
          })),
        })),
  );
  const agentThreads = $derived(
    rawAgentThreads.filter((a) => !hiddenSurfaces.agents.has(agentLinkKey(a.environmentId, a.threadId))),
  );
  const canvasBoards = $derived(rawCanvasBoards.filter((b) => !hiddenSurfaces.boards.has(b.id)));
  const terminals = $derived.by(() => {
    const customTitles = timeline.state.terminalTitles;
    const visible = rawTerminals.filter(
      (t) => !hiddenSurfaces.terminals.has(terminalLinkKey(t.environmentId, t.threadId, t.terminalId)),
    );
    if (!customTitles) return visible;
    return visible.map((t) => {
      const custom = customTitles[terminalLinkKey(t.environmentId, t.threadId, t.terminalId)];
      return custom && custom !== t.title ? { ...t, title: custom } : t;
    });
  });
  const isActiveTaskPrivate = $derived(Boolean(timeline.activeTask && isTaskPrivate(timeline.activeTask)));
  const contextSecret = $derived(isActiveTaskPrivate || outlinerSecret);

  function toggleTaskBrowserSession(taskId: string): void {
    const task = timeline.state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    const nextMode = isTaskBrowserScoped(task) ? "shared" : "scoped";
    timeline.setTaskBrowserSession(taskId, nextMode);
    const nextPartition = nextMode === "scoped" ? taskBrowserPartition(taskId) : BROWSER_PARTITION;
    if (task.tabUids.length > 0) void browserStore.setTabPartition(task.tabUids, nextPartition);
  }

  async function clearTaskBrowserData(taskId: string): Promise<boolean> {
    const res = await browserStore.clearPartitionData(taskBrowserPartition(taskId));
    return res.ok;
  }

  const fallbackSessionScope = $derived.by(() => {
    const task = timeline.activeTask;
    if (!task) return null;
    return {
      taskName: task.name,
      scoped: isTaskBrowserScoped(task),
      onToggle: () => toggleTaskBrowserSession(task.id),
      onClearData: () => clearTaskBrowserData(task.id),
    };
  });

  const visibleSurfaceKeys = $derived(visibleSurfaceKeysForLayout(activeLayout));

  const routeFallback = $derived<RouteFallbackDeps>({
    route: agentsRoute.current,
    localEnvironmentId: agentsEnvironmentId(),
    activeTab: browserStore.activeTab,
    canvasBoardId: navTargets.canvasBoardId ?? canvasPalette.getActiveBoardId() ?? canvasBoards[0]?.id ?? null,
    outlinerThreadId: navTargets.outlinerThread?.id ?? outlinerThreads[0]?.id ?? null,
  });

  const focusedSurfaceKey = $derived(computeFocusedSurfaceKey(multiplexActive, activeLayout, routeFallback));
  const visibleBrowserPaneIds = $derived<ReadonlySet<string>>(
    visibleBrowserPaneIdsForLayout(multiplexActive ? activeLayout : undefined, browserStore.snapshot.tabs),
  );
  const browserHole = $derived(multiplexActive && hasLiveBrowserHoleInLayout(activeLayout, browserStore.snapshot.tabs));

  const primaryCanvasPaneId = $derived(primaryPaneIdForKind(activeLayout, "canvas"));
  const primaryOutlinerPaneId = $derived(primaryPaneIdForKind(activeLayout, "outliner"));

  const currentTaskThreadKeys = $derived.by<ReadonlySet<string> | null>(() => {
    const task = timeline.activeTask;
    if (!task) return null;
    return new Set(task.agentThreads.map((a) => `${a.environmentId}/${a.threadId}`));
  });
  const focusedAgentKey = $derived.by<string | null>(() => {
    const paneSurface = multiplexActive ? timeline.focusedPane?.surface : null;
    if (paneSurface?.kind === "agent") return `${paneSurface.environmentId}/${paneSurface.threadId}`;
    if (agentsRoute.current.view === "thread" && agentsRoute.current.threadId) {
      const env = agentsRoute.current.environmentId ?? agentsEnvironmentId();
      if (env) return `${env}/${agentsRoute.current.threadId}`;
    }
    return null;
  });

  // invariant-ignore: no-unreasoned-effect -- seeds local visit watermarks, auto-captures newly launched top-level threads into the active task, and forwards visible agent status transitions to native OS notifications
  $effect(() => {
    const allThreads = rawAgentThreads;
    const visibleThreads = agentThreads;
    const connectedEnvIds = agentSections.filter((s) => s.phase === "connected").map((s) => s.environmentId);
    const scope = notificationPrefs.scope;
    const taskKeys = currentTaskThreadKeys;
    const focusedKey = focusedAgentKey;
    const focused = windowFocused;
    untrack(() => {
      timeline.syncLiveAgentThreads(allThreads, connectedEnvIds);
      seedLocalVisitBaselines(allThreads);
      const alerts = agentNotificationTracker.observe(visibleThreads, {
        scope,
        currentTaskThreadKeys: taskKeys,
        focusedThreadKey: focusedKey,
        windowFocused: focused,
        bodies: {
          done: copyPlain("agents.notifications.done_body"),
          approval: copyPlain("agents.notifications.approval_body"),
          input: copyPlain("agents.notifications.input_body"),
          failed: copyPlain("agents.notifications.failed_body"),
        },
      });
      for (const alert of alerts) {
        activeNotifiedKeys.add(alert.key);
        if (lastDismissedAgentKey === alert.key) lastDismissedAgentKey = null;
        window.sidebar.contextNotify({
          key: alert.key,
          environmentId: alert.environmentId,
          threadId: alert.threadId,
          title: alert.title,
          body: alert.body,
        });
      }
      if (focused && focusedKey) {
        if (lastDismissedAgentKey !== focusedKey) {
          lastDismissedAgentKey = focusedKey;
          dismissAgentNotification(focusedKey, allThreads.find((t) => t.key === focusedKey)?.title);
        }
      } else {
        lastDismissedAgentKey = null;
      }
      for (const thread of allThreads) {
        if (!activeNotifiedKeys.has(thread.key)) continue;
        if (thread.status === "working" || thread.status === "preparing" || thread.status === "idle") {
          dismissAgentNotification(thread.key, thread.title);
        }
      }
    });
  });

  // invariant-ignore: no-unreasoned-effect -- keeps an active layout on non-utility views, prunes stale browser slots, and syncs BaseWindow hole
  $effect(() => {
    const view = agentsRoute.current.view;
    const hasLayout = Boolean(timeline.activeLayout);
    const suppressed = !multiplexActive;
    const validIds = visibleBrowserPaneIds;
    const hole = browserHole;
    untrack(() => {
      if (!isUtilityView(view) && !hasLayout) {
        if (timeline.activeTask) {
          timeline.ensureActiveLayout(fallbackLayoutForTask(timeline.activeTask));
        } else {
          const firstUnassigned = timeline.unassignedTabs(browserStore.snapshot.tabs)[0];
          timeline.ensureActiveLayout(
            firstUnassigned ? { kind: "browser", tabUid: firstUnassigned.uid } : { kind: "picker" },
          );
        }
      }
      slotRegistry.setSuppressed(suppressed);
      slotRegistry.pruneToPanes(validIds);
    });
    if (hole) document.documentElement.dataset.browserHole = "true";
    else delete document.documentElement.dataset.browserHole;
    return () => delete document.documentElement.dataset.browserHole;
  });

  // invariant-ignore: no-unreasoned-effect -- reconciles live browser tabs with the workspace timeline store once initial state has hydrated
  $effect(() => {
    if (!browserStore.hydrated) return;
    const tabs = rawLiveTabs;
    untrack(() => timeline.syncLiveTabs(tabs));
  });

  // invariant-ignore: no-unreasoned-effect -- mirrors Outliner thread privacy onto linked TimelineTasks and enforces fail-closed partitions
  $effect(() => {
    track(outlinerStore.rev);
    const allowClear = outlinerStore.caughtUp;
    if (!outlinerStore.ready || timeline.state.tasks.length === 0) return;
    const updates = untrack(() => timeline.syncPrivacyFromModel(outlinerStore.model, { allowClear }));
    for (const u of updates) {
      if (u.tabUids.length > 0) void browserStore.setTabPartition(u.tabUids, u.partition);
    }
  });

  // Shares active private task root IDs with Outliner views so backlinks and refs unmask while active.
  watch(
    () => unlockedPrivateRoots,
    (roots) => {
      privacyContext.setUnlockedRoots(roots);
    },
  );

  // invariant-ignore: no-unreasoned-effect -- keeps main-process BrowserManager aware of private task tab UIDs for Layer A history and closed-stack suppression
  $effect(() => {
    if (!browserStore.hydrated) return;
    browserStore.setPrivateTabs(privateTabUidsInState(timeline.state));
  });

  // invariant-ignore: no-unreasoned-effect -- enforces window-level content protection across all panes while a private task is active or an inline peek is open
  $effect(() => {
    const secret = contextSecret;
    window.sidebar.inPrivate(secret);
    if (secret) document.documentElement.dataset.private = "true";
    else delete document.documentElement.dataset.private;
    return () => {
      window.sidebar.inPrivate(false);
      delete document.documentElement.dataset.private;
    };
  });

  const stageActiveSurface = $derived(stageSurfaceIntent(activeLayout, multiplexActive));

  const ensureStage = (): void => {
    if (isUtilityView(agentsRoute.current.view)) agentsRoute.openBrowser();
  };

  let sidebarFocusSeq = $state(0);

  function focusTimelineSidebar(): void {
    if (!agentsLayout.sidebarVisible) agentsLayout.toggleSidebar();
    sidebarFocusSeq += 1;
  }

  function focusAppRoot(): void {
    const apply = (): void => {
      if (hasBlockingModal()) return;
      if (document.activeElement?.closest(".cm-editor")) return;
      document.querySelector<HTMLElement>("[data-app-root]")?.focus({ preventScroll: true });
    };
    apply();
    void tick().then(() => {
      if (timeline.focusedPane?.surface.kind === "agent") apply();
    });
  }

  function returnFocusToStage(): void {
    const surface = timeline.focusedPane?.surface;
    if (surface?.kind === "browser") {
      browserStore.selectTab(surface.tabUid);
      return;
    }
    if (surface?.kind === "agent") {
      focusAppRoot();
      return;
    }
    const paneEl = document.querySelector<HTMLElement>('[data-workspace-stage] [data-pane-focused="true"]');
    const target =
      paneEl?.querySelector<HTMLElement>(
        '[data-key-scope="exclusive"], [data-key-scope="shell"], textarea, input, [tabindex="-1"]',
      ) ?? paneEl;
    target?.focus({ preventScroll: true });
  }

  const ctrl = setWorkspaceController(
    new WorkspaceController({
      timeline,
      browserStore,
      slotRegistry,
      canvasPalette,
      canvasBoardsStore,
      liveFramesBridge,
      getLiveTabs: () => liveTabs,
      getAgentThreads: () => agentThreads,
      getTaskAgentRollups: () => taskAgentRollups,
      getAgentSections: () => agentSections,
      getCanvasBoards: () => canvasBoards,
      getOutlinerThreads: () => outlinerThreads,
      getHiddenOutlinerThreads: () => hiddenOutlinerThreads,
      getTerminals: () => terminals,
      getFocusedSurfaceKey: () => focusedSurfaceKey,
      getVisibleSurfaceKeys: () => visibleSurfaceKeys,
      getExtensionsRouteActive: () => extensionsRouteActive,
      getSidebarFocusSeq: () => sidebarFocusSeq,
      getPrimaryCanvasPaneId: () => primaryCanvasPaneId,
      getPrimaryOutlinerPaneId: () => primaryOutlinerPaneId,
      getStoreReady: () => storeReady,
      getCanvasServer: () => canvasServer,
      getDefaultOutlinerThreadId: () => routeFallback.outlinerThreadId,
      getDefaultCanvasBoardId: () => routeFallback.canvasBoardId,
      ensureStage,
      onSelectCanvasBoard: (boardId) => (navTargets.canvasBoardId = boardId),
      onOpenExtensions: () => agentsRoute.openExtensions(),
      onOpenMachineSettings: (envId) => agentsRoute.openProviders(envId),
      onDismissAgentNotification: (key) => dismissAgentNotification(key),
      onFocusSidebar: focusTimelineSidebar,
      onFocusAgentStage: focusAppRoot,
      onReturnFocusToStage: returnFocusToStage,
      onSplitDraggingChange: (dragging) => (splitDragging = dragging),
      onSidebarDraggingChange: (dragging) => (sidebarDragging = dragging),
      onOutlinerSecretChange: (secret) => (outlinerSecret = secret),
      onToggleTaskBrowserSession: toggleTaskBrowserSession,
      onClearTaskBrowserData: clearTaskBrowserData,
    }),
  );

  const hostCommands = createHostCommandRouter({
    browserStore,
    onOpenCommandBar: () => {
      ctrl.mru.closeWorkspace();
      ctrl.mru.closeTasks();
      mruStore.toggleQuick();
    },
    onToggleSidebar: () => agentsLayout.toggleSidebar(),
    onFocusSidebar: focusTimelineSidebar,
    onCloseActive: () => closeActiveWorkspaceItem(timeline, browserStore, multiplexActive, slotRegistry),
    onReopenTab: ctrl.reopenBrowserTab,
    onPauseTask: ctrl.pauseTaskAndRestore,
    onPaneCommand: (cmd) => {
      if (cmd === "pane-focus-right" && document.activeElement?.closest("[data-task-timeline-tree]")) {
        returnFocusToStage();
        return;
      }
      ctrl.runPaneCommand(cmd);
    },
  });

  const outlinerPalette = createOutlinerPaletteProvider({
    isActive: () => agentsRoute.current.view === "outliner" || timeline.focusedPane?.surface.kind === "outliner",
  });
  const browserPalette = createBrowserPaletteProvider({
    store: browserStore,
    isBrowserActive: () => agentsRoute.current.view === "browser" || timeline.focusedPane?.surface.kind === "browser",
    onOpenTab: (uid, split) => ctrl.openBrowserTab(uid, split),
    onNewTab: (url) => ctrl.palette.openTabForCurrentDestination(url),
    onReopenTab: ctrl.reopenBrowserTab,
    onOpenExtensions: () => agentsRoute.openExtensions(),
    getDestinationLabel: () => ctrl.palette.getDestinationLabel(),
    getHiddenTabUids: () => hiddenSurfaces.tabs,
  });
  const terminalPalette = createTerminalPaletteProvider({
    isActive: () => true,
    isTerminalFocused: () => timeline.focusedPane?.surface.kind === "terminal",
    getTerminals: () => terminals,
    getLaunchPlan: () =>
      getWorkspaceTerminalLaunchPlan({
        task: timeline.activeTask,
        layout: activeLayout,
        agentThreads,
        terminals,
      }),
    onOpenTerminal: ctrl.openTerminal,
    onCreateTerminal: ctrl.createNewTerminal,
  });

  const initialDraft = $derived<AgentDraftSeed | null>(
    navTargets.draft ? { text: navTargets.draft.text, entryTitle: navTargets.draft.title } : null,
  );
  const newThreadDefaults = $derived<Partial<NewThreadChoice> | null>(
    resolveTaskAgentDefaults({
      task: timeline.activeTask,
      layout: activeLayout,
      agentThreads: rawAgentThreads,
      terminals: rawTerminals,
      agentSections: rawAgentSections,
    }),
  );

  function handleNewThreadChoice(choice: NewThreadChoice): void {
    const activeTask = timeline.activeTask;
    if (!activeTask) return;
    timeline.setTaskAgentDefaults(activeTask.id, choice);
  }
  const canvasHostConfig = $derived<CanvasHostConfig>(
    createCanvasHostConfig({
      canvasServer,
      boardId: navTargets.canvasBoardId,
      liveFrames: liveFramesBridge,
      paletteHost: canvasPalette.host,
    }),
  );

  function handleThreadCreated(environmentId: string, threadId: string): void {
    const pending = navTargets.draft;
    const matched = rawAgentThreads.find((a) => a.environmentId === environmentId && a.threadId === threadId);
    timeline.captureNewAgentThread({
      environmentId,
      threadId,
      title: matched?.title ?? pending?.title ?? "New thread",
    });
    ctrl.openAgentThread(environmentId, threadId);
    if (!pending) return;
    navTargets.draft = null;
    linkEntryToAgentThread(pending.entryId, environmentId, threadId);
  }

  let lastUsageLimitsJson = "";
  // invariant-ignore: no-unreasoned-effect -- syncs reactive T3 usage limits from the agents store over IPC to the sidebar stats service
  $effect(() => {
    const plans = agentUsageLimits();
    const json = JSON.stringify(plans);
    if (json === lastUsageLimitsJson) return;
    lastUsageLimitsJson = json;
    window.sidebar.statsSetUsageLimits(plans.map((p) => ({ ...p, windows: [...p.windows] })));
  });

  onMount(() => {
    const syncFocus = () => {
      windowFocused = document.visibilityState === "visible" && document.hasFocus();
    };
    window.addEventListener("focus", syncFocus);
    window.addEventListener("blur", syncFocus);
    document.addEventListener("visibilitychange", syncFocus);
    const disconnectBrowser = browserStore.connect({
      onHostCommand: (cmd) => hostCommands[cmd](),
      onHydrated: (snap) => reconcileHydratedBrowserState(timeline, browserStore, snap),
      onTabEvent: (event) =>
        handleBrowserTabEvent(event, {
          timeline,
          slotRegistry,
          browserStore,
          getLiveTabs: () => rawLiveTabs,
          isStageActive: () => multiplexActive,
          ensureStage,
        }),
    });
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
      buildInfo = mergePendingUpdate(buildInfo, pending);
    });
    window.sidebar.onContextNavigate((target) => {
      if (target.kind === "providers") {
        agentsRoute.openProviders(target.environmentId);
        return;
      }
      navTargets = applyContextOpenTarget(navTargets, target, () => ++navSeq, ctrl);
    });
    window.sidebar.onStatsRefreshUsageLimits(() => {
      void refreshAgentUsageLimits();
    });
    window.sidebar.contextReady();
    const stopListeners = attachContextWindowListeners({
      isMac,
      isOverlayOpen: () => ctrl.overlayOpen || mruStore.mode !== "closed",
      onPaneCommand: (cmd) => {
        if (cmd === "pane-focus-right" && document.activeElement?.closest("[data-task-timeline-tree]")) {
          returnFocusToStage();
          return;
        }
        ctrl.runPaneCommand(cmd);
      },
      onResize: () => slotRegistry.remeasureAll(),
    });
    window.__contextMemoryProbe = (): ShellSurfaceItem[] => {
      const canvasMem = getCanvasMemoryStats();
      const wasmKb = Math.round(canvasMem.wasmBytes / 1024);
      const gpuKb = Math.round(canvasMem.gpuEstimateBytes / 1024);
      const canvasLoaded = wasmKb > 0 || canvasMem.activeRenderers > 0;
      const canvasParts: string[] = [];
      if (wasmKb > 0) canvasParts.push(`WASM ${formatMemKb(wasmKb)}`);
      if (gpuKb > 0) canvasParts.push(`GPU est. ${formatMemKb(gpuKb)}`);
      const items: ShellSurfaceItem[] = [
        {
          id: "canvas",
          label: "Canvas",
          detail: canvasLoaded
            ? `${canvasMem.activeRenderers || 1} renderer${canvasMem.activeRenderers === 1 ? "" : "s"}`
            : "Not loaded",
          ...(wasmKb + gpuKb > 0 ? { estimatedKb: wasmKb + gpuKb } : {}),
          ...(canvasParts.length > 0 ? { subdetail: canvasParts.join(", ") } : {}),
          count: canvasBoards.length,
        },
        {
          id: "agents",
          label: "Agents",
          detail: `${agentThreads.length} thread${agentThreads.length === 1 ? "" : "s"}`,
          count: agentThreads.length,
        },
        {
          id: "terminals",
          label: "Terminals",
          detail: `${terminals.length} session${terminals.length === 1 ? "" : "s"}`,
          count: terminals.length,
        },
        {
          id: "outliner",
          label: "Outliner",
          detail: `${outlinerStore.model.entries.size} entries`,
          subdetail: `${outlinerThreads.length} threads`,
          count: outlinerStore.model.entries.size,
        },
      ];
      return items;
    };
    window.__contextDebug = {
      snapshot: () => {
        if (contextSecret || document.documentElement.hasAttribute("data-private")) {
          return { private: true };
        }
        const layout = timeline.activeLayout;
        const leaves = layout
          ? listLeaves(layout.root).map((leaf) => {
              const s = leaf.surface;
              return {
                paneId: leaf.id,
                focused: leaf.id === layout.focusedPaneId,
                kind: s.kind,
                ...(s.kind === "agent"
                  ? {
                      environmentId: s.environmentId,
                      threadId: s.threadId,
                      summary:
                        agentThreads.find((t) => t.environmentId === s.environmentId && t.threadId === s.threadId) ??
                        null,
                    }
                  : s.kind === "terminal"
                    ? { environmentId: s.environmentId, threadId: s.threadId, terminalId: s.terminalId }
                    : s.kind === "browser"
                      ? { tabUid: s.tabUid }
                      : s.kind === "canvas"
                        ? { boardId: s.boardId }
                        : s.kind === "outliner"
                          ? { threadId: s.threadId }
                          : {}),
              };
            })
          : [];
        return {
          private: false,
          windowFocused,
          sidebarMode: timeline.sidebarMode,
          activeTask: timeline.activeTask
            ? { id: timeline.activeTask.id, name: timeline.activeTask.name, color: timeline.activeTask.color }
            : null,
          taskCount: timeline.state.tasks.length,
          focusedPaneId: layout?.focusedPaneId ?? null,
          visiblePanes: leaves,
          counts: {
            liveTabs: liveTabs.length,
            agentThreads: agentThreads.length,
            terminals: terminals.length,
            canvasBoards: canvasBoards.length,
            outlinerThreads: outlinerThreads.length,
          },
          agentMachines: agentSections.map((m) => ({
            environmentId: m.environmentId,
            label: m.label,
            kind: m.kind,
            phase: m.phase,
            note: m.note,
            projectCount: m.projects.length,
          })),
          route: { view: agentsRoute.current.view },
          build: buildInfo
            ? {
                runningSha: buildInfo.runningSha,
                runningBranch: buildInfo.runningBranch ?? null,
                runningDirty: buildInfo.runningDirty ?? false,
                stagedSha: buildInfo.stagedSha,
              }
            : null,
        };
      },
    };
    return () => {
      window.removeEventListener("focus", syncFocus);
      window.removeEventListener("blur", syncFocus);
      document.removeEventListener("visibilitychange", syncFocus);
      delete window.__contextMemoryProbe;
      delete window.__contextDebug;
      privacyContext.setUnlockedRoots([]);
      stopListeners();
      slotRegistry.clear();
      stopTimelineClock();
      disconnectBrowser();
    };
  });
</script>

{#snippet timelineSidebar()}
  <TaskTimelineSidebar />
{/snippet}

{#snippet allSidebar()}
  <AllWorkspaceSidebar visibleTabs={liveTabs} {agentSections} {terminals} {canvasBoards} {outlinerThreads} />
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
      {initialDraft}
      initialIssues={navTargets.issues}
      initialExtensions={navTargets.extensionsSeq}
      sidebarBody={timeline.sidebarMode === "timeline" ? timelineSidebar : allSidebar}
      onFocusSidebarBody={focusTimelineSidebar}
      stageActive={multiplexActive}
      stageTransparent={browserHole}
      {stageActiveSurface}
      onOpenSurface={ctrl.openSurfaceIntent}
      paletteProviders={[
        outlinerPalette,
        canvasPalette.provider,
        browserPalette,
        terminalPalette,
        ctrl.palette.provider,
      ]}
      paletteDestination={ctrl.palette.destinationHost}
      hiddenThreadKeys={hiddenSurfaces.agents}
      onMruStep={(delta) => ctrl.stepTasks(delta)}
      onSplitThread={(envId, threadId) => ctrl.openAgentThread(envId, threadId, true)}
      onCaptureScreenshot={() => window.sidebar.reviewCapture()}
      onThreadCreated={handleThreadCreated}
      {newThreadDefaults}
      onNewThreadChoice={handleNewThreadChoice}
      onRestartToUpdate={() => window.sidebar.restartToUpdate()}
      fetchLinkTitle={(url) => window.sidebar.linkTitle(url)}
      fetchLinkIcon={(url) => window.sidebar.linkIcon(url)}
    >
      {#snippet sidebarNavExtra()}
        <TimelineNavControls />
      {/snippet}
      {#snippet stage({ overlayBlocking })}
        {#if activeLayout}
          <WorkspaceStage
            layout={activeLayout}
            overlayBlocking={overlayBlocking || ctrl.overlayOpen || splitDragging || sidebarDragging}
          />
        {/if}
      {/snippet}
      {#snippet outliner({ active })}
        <EmbeddedOutliner
          {active}
          targetThread={navTargets.outlinerThread}
          onSecretChange={(secret: boolean) => (outlinerSecret = secret)}
        />
      {/snippet}
      {#snippet canvas({ active })}
        {#if storeReady}
          <EmbeddedCanvas {active} hostConfig={canvasHostConfig} onActiveChange={canvasPalette.setActive} />
        {/if}
      {/snippet}
      {#snippet browserHeader()}
        <BrowserHeader
          store={browserStore}
          visibleTabs={liveTabs}
          sessionScope={fallbackSessionScope}
          onOpenExtensions={() => agentsRoute.openExtensions()}
        />
      {/snippet}
      {#snippet browser({ active, overlayBlocking })}
        <BrowserViewport
          store={browserStore}
          {active}
          overlayBlocking={overlayBlocking || ctrl.overlayOpen}
          paneId="__fallback_browser__"
          {slotRegistry}
          onNewTab={() => ctrl.openNewBrowserTab()}
        />
      {/snippet}
      {#snippet extensionsHeader()}
        <BrowserExtensionsHeader store={browserStore} onOpenUrl={(url: string) => ctrl.openNewBrowserTab(url)} />
      {/snippet}
      {#snippet extensions()}
        <BrowserExtensionsView store={browserStore} onOpenBrowser={() => agentsRoute.openBrowser()} />
      {/snippet}
    </AgentsView>
  </div>
  <MruSwitcher />
  <BrowserOverlayLayer store={browserStore} onOpenExtensions={() => agentsRoute.openExtensions()} />
  <DevOverlay
    app="agents"
    transport={reviewTransport}
    anchor={browserHole ? "bottom-left" : "bottom-right"}
    offset={{ x: 16, y: browserHole ? 14 : 56 }}
  />
</div>

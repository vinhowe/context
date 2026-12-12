<script lang="ts">
  import { setCopyStore } from "@context/dev-review";
  import { untrack } from "svelte";

  import AgentsMain from "./components/AgentsMain.svelte";
  import AgentsOverlays from "./components/AgentsOverlays.svelte";
  import ConnectionOverlay from "./components/ConnectionOverlay.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import StatusLine from "./components/StatusLine.svelte";
  import { startKeyboard } from "./keys/keyboard";
  import { findActiveEmbeddedKeyScope, isInsideEmbeddedKeyScope } from "@context/ui/keys";
  import { nav } from "./keys/nav.svelte";
  import { useCopyStore } from "./lib/copy";
  import { seedDefaultSshPeers } from "./lib/defaultPeers";
  import { applyInitialTarget } from "./lib/initialTarget";
  import { formatIssueDraft, issuesStore, type Issue } from "./lib/issues.svelte";
  import { mainRegionForView } from "./lib/layout";
  import { layout, observeLayoutSizes, startLayoutKeys } from "./lib/layout.svelte";
  import { setLinkMeta } from "./lib/linkMeta";
  import { environmentId, machines } from "./lib/machines";
  import { mruStore } from "./lib/mru.svelte";
  import { route, setHashRouting } from "./lib/route.svelte";
  import { startSshPrompts } from "./lib/sshPrompts";
  import {
    buildIssueTargets,
    buildThreadTargets,
    orderMruTargets,
    routeSwitchKey,
    type QuickActionId,
    type SwitchTarget,
  } from "./lib/switcher";
  import { startSwitcherKeys } from "./lib/switcherKeys";
  import { shellView } from "./lib/t3";
  import type { AgentDraftSeed, AgentsViewProps } from "./lib/types";
  import { cn } from "@context/ui";
  import { createViewActions } from "./lib/viewActions";

  const {
    embedded = false,
    copyStore: externalCopyStore,
    defaultSshPeers = [],
    issuesUrl = "",
    buildCommit,
    buildInfo = null,
    initialThread = null,
    initialDraft = null,
    initialIssues = null,
    initialOutliner = null,
    initialCanvas = null,
    initialBrowser = null,
    initialExtensions = null,
    sidebarNavExtra,
    sidebarBody,
    onFocusSidebarBody,
    outliner,
    canvas,
    browserHeader,
    browser,
    extensionsHeader,
    extensions,
    stage,
    stageActive = false,
    stageTransparent = false,
    stageActiveSurface = null,
    onOpenSurface,
    paletteProviders = [],
    paletteDestination,
    hiddenThreadKeys,
    onMruStep,
    onSplitThread,
    onCaptureScreenshot,
    onThreadCreated,
    onRestartToUpdate,
    onExit,
    fetchLinkTitle,
    fetchLinkIcon,
  }: AgentsViewProps = $props();

  untrack(() => {
    setCopyStore(useCopyStore(externalCopyStore));
    setLinkMeta({ fetchLinkTitle, fetchLinkIcon });
    setHashRouting(!embedded);
  });

  const id = $derived(environmentId());
  const knownMachines = $derived(machines());
  const hasOutliner = $derived(outliner !== undefined);
  const outlinerActive = $derived(hasOutliner && route.current.view === "outliner");
  let outlinerMounted = $state(false);
  const hasCanvas = $derived(canvas !== undefined);
  const canvasActive = $derived(hasCanvas && route.current.view === "canvas");
  let canvasMounted = $state(false);
  const hasBrowser = $derived(browser !== undefined);
  const browserActive = $derived(hasBrowser && route.current.view === "browser");
  let browserMounted = $state(false);
  const hasExtensions = $derived(extensions !== undefined);
  const extensionsActive = $derived(hasExtensions && route.current.view === "extensions");
  const overlayBlocking = $derived(
    layout.sidebarOverlay || nav.help || Boolean(nav.picker) || Boolean(nav.confirm) || mruStore.mode !== "closed",
  );
  const customStageActive = $derived(stage !== undefined && stageActive);
  const embeddedSurfaceActive = $derived(
    (outlinerActive || canvasActive || customStageActive) && !layout.sidebarOverlay,
  );
  const currentSwitchKey = $derived(routeSwitchKey(route.current, id));
  const switchTargets = $derived.by<SwitchTarget[]>(() => {
    const shells = new Map(knownMachines.map((machine) => [machine.id, shellView(machine.id)]));
    const threads = buildThreadTargets(knownMachines, shells).filter(
      (t) => !hiddenThreadKeys?.has(`${t.environmentId}/${t.threadId}`),
    );
    return [...threads, ...buildIssueTargets(issuesStore.byId)];
  });

  /** An issue currently being spawned into a NewThread; cleared once the thread is created. */
  let spawningIssue = $state<Issue | null>(null);
  let draftSeed = $state<AgentDraftSeed | null>(null);
  const activeDraft = $derived(spawningIssue ? formatIssueDraft(spawningIssue, issuesStore.byId) : draftSeed);

  /** The open thread's machine; saved machines register a moment after this app's own. */
  const threadMachine = $derived(route.current.view === "thread" ? (route.current.environmentId ?? id) : null);
  const threadMachineKnown = $derived(knownMachines.some((machine) => machine.id === threadMachine));
  /** Past this, a missing machine isn't coming: it was forgotten, or never saved (dev builds). */
  let gaveUp = $state(false);
  $effect(() => {
    if (threadMachine === null || threadMachineKnown) return;
    gaveUp = false;
    const timer = setTimeout(() => (gaveUp = true), 5000);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    useCopyStore(externalCopyStore);
    return () => {
      useCopyStore();
    };
  });

  $effect(() => {
    setLinkMeta({ fetchLinkTitle, fetchLinkIcon });
    return () => {
      setLinkMeta({});
    };
  });

  $effect(() => {
    setHashRouting(!embedded);
    return () => setHashRouting(true);
  });

  $effect(() => {
    if (buildInfo) issuesStore.setBuildInfo(buildInfo);
    else if (buildCommit) issuesStore.setBuildInfo({ runningSha: buildCommit, stagedSha: null });
  });

  $effect(() => {
    if (embedded && !issuesUrl) return;
    return issuesStore.connect(issuesUrl);
  });

  $effect(() => {
    if (id === null || defaultSshPeers.length === 0) return;
    seedDefaultSshPeers(defaultSshPeers, knownMachines);
  });

  $effect(() => {
    const target = {
      issues: initialIssues,
      thread: initialThread,
      draft: initialDraft,
      openOutliner: initialOutliner,
      openCanvas: initialCanvas,
      openBrowser: initialBrowser,
      openExtensions: initialExtensions,
      hasOutliner: outliner !== undefined,
      hasCanvas: canvas !== undefined,
      hasBrowser: browser !== undefined,
      hasExtensions: extensions !== undefined,
      clearSpawning: () => (spawningIssue = null),
      setDraftSeed: (seed: AgentDraftSeed | null) => (draftSeed = seed),
    };
    untrack(() => applyInitialTarget(target));
  });

  // Mount embedded surfaces lazily on first visit and restore root focus when entering a native view.
  $effect(() => {
    if (outlinerActive) outlinerMounted = true;
    if (canvasActive) canvasMounted = true;
    if (browserActive) browserMounted = true;
    const view = route.current.view;
    const nativeView = view === "new" || view === "thread" || view === "issues" || view === "providers";
    if (
      nativeView &&
      !outlinerActive &&
      !canvasActive &&
      !browserActive &&
      !extensionsActive &&
      !customStageActive &&
      (document.activeElement === document.body || isInsideEmbeddedKeyScope(document.activeElement))
    ) {
      nav.focusRootIfOutside();
    }
  });

  const actions = createViewActions({
    setSpawning: (issue) => (spawningIssue = issue),
    getSpawning: () => spawningIssue,
    clearDraft: () => (draftSeed = null),
    onThreadCreated: (envId, threadId) => onThreadCreated?.(envId, threadId),
    onOpenSurface: (intent) => {
      if (!onOpenSurface) return false;
      onOpenSurface(intent);
      return true;
    },
  });

  function handleQuickAction(action: QuickActionId): void {
    if (action === "goProviders") actions.goProviders();
    else nav.run(action, 1);
  }

  let root: HTMLDivElement;
  let mainEl: HTMLElement;

  $effect(() => {
    if (currentSwitchKey) mruStore.record(currentSwitchKey);
  });
  $effect(() => {
    const stopKeys = startKeyboard(root);
    const stopSurfaceFocus = nav.registerSurfaceFocus(() => {
      if (!embeddedSurfaceActive) return false;
      const surface = findActiveEmbeddedKeyScope(root);
      if (!surface) return false;
      surface.focus({ preventScroll: true });
      return true;
    });
    if (embedded) root.focus({ preventScroll: true });
    return () => {
      stopSurfaceFocus();
      stopKeys();
    };
  });
  $effect(() => observeLayoutSizes(root, mainEl));
  $effect(() =>
    startLayoutKeys({
      onToggleSidebar: () => layout.toggleSidebar(),
      onOpenSettings: () => actions.goProviders(),
      onEscapeDrawer: () => {
        if (!layout.sidebarOverlay || nav.picker || nav.help || nav.confirm || mruStore.mode !== "closed") {
          return false;
        }
        layout.closeDrawer();
        return true;
      },
    }),
  );
  // Keep focus aligned when toggling the narrow sidebar overlay drawer over native or embedded views.
  $effect(() => {
    if (layout.sidebarOverlay) {
      nav.focus("sidebar");
      nav.focusRoot();
    } else if (!layout.sidebarVisible && nav.region === "sidebar") {
      nav.focus(mainRegionForView(route.current.view));
    } else if (embeddedSurfaceActive && document.activeElement === root) {
      nav.leaveEditor();
    }
  });
  $effect(() =>
    startSwitcherKeys({
      getMruTargets: () => orderMruTargets(switchTargets, mruStore.entries, currentSwitchKey),
      onCommitMru: actions.switchTarget,
      onMruStep,
    }),
  );
  $effect(() => startSshPrompts());
  $effect(() => nav.registerGlobal("newThread", () => actions.newThread()));
  $effect(() => nav.registerGlobal("goIssues", () => actions.goIssues()));
  $effect(() => nav.registerGlobal("goVerify", () => actions.goVerify()));
  $effect(() => (outliner ? nav.registerGlobal("goOutliner", () => actions.goOutliner()) : undefined));
  $effect(() => (canvas ? nav.registerGlobal("goCanvas", () => actions.goCanvas()) : undefined));
  $effect(() => (onExit ? nav.registerGlobal("exit", () => onExit()) : undefined));
</script>

<!-- Focusable so the app can take the keyboard back from an editor. -->
<div
  class={cn(
    "relative grid grid-rows-[minmax(0,1fr)_auto] text-foreground outline-none",
    browserActive || (customStageActive && stageTransparent) ? "bg-transparent" : "bg-background",
    layout.sidebarDocked ? "grid-cols-[15rem_minmax(0,1fr)]" : "grid-cols-[minmax(0,1fr)]",
    embedded ? "h-full" : "h-dvh",
  )}
  tabindex="-1"
  data-app-root
  data-narrow={layout.narrow ? "" : undefined}
  data-sidebar-collapsed={layout.sidebarDocked ? undefined : ""}
  bind:this={root}
>
  <Sidebar
    localId={id}
    {hasOutliner}
    {hasCanvas}
    stageActive={customStageActive}
    activeSurface={stageActiveSurface}
    navExtra={sidebarNavExtra}
    body={sidebarBody}
    onFocusBody={onFocusSidebarBody}
    {onOpenSurface}
    onOpenSettings={actions.goProviders}
    {onExit}
  />
  <main class="@container flex min-h-0 min-w-0 flex-col" bind:this={mainEl}>
    {#if customStageActive && stage}
      {@render stage({ overlayBlocking })}
    {:else}
      <AgentsMain
        {id}
        {outliner}
        {outlinerMounted}
        {outlinerActive}
        {canvas}
        {canvasMounted}
        {canvasActive}
        {browserHeader}
        {browser}
        {browserMounted}
        {browserActive}
        {overlayBlocking}
        {extensionsHeader}
        {extensions}
        {extensionsActive}
        {threadMachine}
        {threadMachineKnown}
        {gaveUp}
        {activeDraft}
        onSpawnIssue={actions.spawnIssue}
        onOpenIssueThread={actions.openIssueThread}
        onThreadCreated={actions.threadCreated}
        {onCaptureScreenshot}
        {onRestartToUpdate}
      />
    {/if}
  </main>
  <ConnectionOverlay
    bottomOffset={!outlinerActive && !canvasActive && !browserActive && !extensionsActive && !customStageActive}
  />
  {#if !outlinerActive && !canvasActive && !browserActive && !extensionsActive && !customStageActive}<StatusLine />{/if}
</div>
<AgentsOverlays
  targets={switchTargets}
  currentKey={currentSwitchKey}
  {hasOutliner}
  {hasCanvas}
  {paletteProviders}
  {paletteDestination}
  onSelectTarget={actions.switchTarget}
  onSplitTarget={onSplitThread
    ? (target: SwitchTarget) => {
        if (target.kind === "thread") onSplitThread(target.environmentId, target.threadId);
        else actions.switchTarget(target);
      }
    : undefined}
  onSelectAction={handleQuickAction}
/>

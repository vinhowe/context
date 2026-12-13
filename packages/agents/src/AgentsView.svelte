<script lang="ts">
  import { setCopyStore } from "@context/dev-review";
  import { Icon, cn } from "@context/ui";
  import { findActiveEmbeddedKeyScope, isInsideEmbeddedKeyScope } from "@context/ui/keys";
  import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
  import { untrack } from "svelte";

  import Help from "./components/Help.svelte";
  import IssuesView from "./components/IssuesView.svelte";
  import MainTopbar from "./components/MainTopbar.svelte";
  import MruSwitcher from "./components/MruSwitcher.svelte";
  import NewThread from "./components/NewThread.svelte";
  import Picker from "./components/Picker.svelte";
  import ProvidersView from "./components/ProvidersView.svelte";
  import QuickSwitcher from "./components/QuickSwitcher.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import SidebarShell from "./components/SidebarShell.svelte";
  import StatusLine from "./components/StatusLine.svelte";
  import Text from "./components/Text.svelte";
  import Thread from "./components/Thread.svelte";
  import { startKeyboard } from "./keys/keyboard";
  import { nav } from "./keys/nav.svelte";
  import { computeConnectionStatus } from "./lib/connectionStatus";
  import { copy, useCopyStore } from "./lib/copy";
  import { formatIssueDraft, issuesStore, type Issue, type IssueThreadRef } from "./lib/issues.svelte";
  import { layout, mainRegionForView, observeLayoutSizes, startLayoutKeys } from "./lib/layout.svelte";
  import { setLinkMeta } from "./lib/linkMeta";
  import { environmentId, localConnectionPhase, machines, seedDefaultSshPeers } from "./lib/machines";
  import { mruStore } from "./lib/mru.svelte";
  import { route, setHashRouting } from "./lib/route.svelte";
  import { startSshPrompts } from "./lib/ssh";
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
  import type { AgentDraftSeed, AgentSurfaceIntent, AgentsViewProps } from "./lib/types";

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
    stageActiveSurface = null,
    onOpenSurface,
    paletteProviders = [],
    paletteDestination,
    quickSwitcherOverlay,
    hiddenThreadKeys,
    onMruStep,
    onSplitThread,
    onCaptureScreenshot,
    onThreadCreated,
    newThreadDefaults = null,
    onNewThreadChoice,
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
    layout.sidebarOverlay ||
      nav.help ||
      Boolean(nav.picker) ||
      Boolean(nav.confirm) ||
      (mruStore.mode !== "closed" && !(mruStore.mode === "quick" && quickSwitcherOverlay)),
  );
  const customStageActive = $derived(stage !== undefined && stageActive);
  const embeddedSurfaceActive = $derived(
    (outlinerActive || canvasActive || customStageActive) && !layout.sidebarOverlay,
  );
  const showStatusChrome = $derived(
    !outlinerActive && !canvasActive && !browserActive && !extensionsActive && !customStageActive,
  );
  const connectionStatus = $derived(computeConnectionStatus(localConnectionPhase(), issuesStore.connection));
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

  function clearDraftState(): void {
    spawningIssue = null;
    draftSeed = null;
  }

  function openRegion(action: () => void, region?: "form" | "issues" | "providers" | "transcript"): void {
    layout.closeDrawer();
    nav.held = false;
    action();
    if (region) {
      nav.focus(region);
      nav.focusRootIfOutside();
    }
  }

  function openOrFallback(intent: AgentSurfaceIntent, fallback: () => void): void {
    if (onOpenSurface) onOpenSurface(intent);
    else fallback();
  }

  const goProviders = (envId?: EnvironmentId) => openRegion(() => route.openProviders(envId), "providers");

  function openNewThread(): void {
    openRegion(() => {
      clearDraftState();
      route.openNew();
    }, "form");
  }

  function spawnIssue(issue: Issue): void {
    openRegion(() => {
      spawningIssue = issue;
      draftSeed = null;
      route.openNew();
    }, "form");
  }

  function openIssueThread(ref: IssueThreadRef): void {
    const envId = ref.environmentId as EnvironmentId;
    const threadId = ref.threadId as ThreadId;
    openRegion(
      () => openOrFallback({ kind: "thread", environmentId: envId, threadId }, () => route.openThread(envId, threadId)),
      "transcript",
    );
  }

  function handleThreadCreated(envId: EnvironmentId, threadId: ThreadId): void {
    const linked = spawningIssue;
    clearDraftState();
    if (linked) void issuesStore.linkThread(linked.id, { environmentId: envId, threadId });
    onThreadCreated?.(envId, threadId);
  }

  function switchTarget(target: SwitchTarget): void {
    clearDraftState();
    if (target.kind === "thread") {
      openRegion(
        () =>
          openOrFallback({ kind: "thread", environmentId: target.environmentId, threadId: target.threadId }, () =>
            route.openThread(target.environmentId, target.threadId),
          ),
        "transcript",
      );
    } else {
      openRegion(() => route.openIssues(target.tab, target.issueId), "issues");
    }
  }

  function handleQuickAction(action: QuickActionId): void {
    if (action === "goProviders") goProviders();
    else nav.run(action, 1);
  }

  // Apply external navigation targets pushed into `<AgentsView>` by its host window.
  $effect(() => {
    const targets = {
      issues: initialIssues,
      thread: initialThread,
      draft: initialDraft,
      openOutliner: initialOutliner,
      openCanvas: initialCanvas,
      openBrowser: initialBrowser,
      openExtensions: initialExtensions,
    };
    const available = { outliner: hasOutliner, canvas: hasCanvas, browser: hasBrowser, extensions: hasExtensions };
    untrack(() => {
      if (targets.issues) {
        clearDraftState();
        route.openIssues(
          targets.issues.tab ?? (issuesStore.verify.length > 0 ? "verify" : "ready"),
          targets.issues.issueId,
        );
        nav.focus("issues");
        nav.leaveEditor();
      } else if (targets.thread) {
        clearDraftState();
        route.openThread(targets.thread.environmentId, targets.thread.threadId);
        nav.leaveEditor();
      } else if (targets.draft) {
        spawningIssue = null;
        draftSeed = targets.draft;
        route.openNew();
        nav.focus("form");
        nav.leaveEditor();
      } else {
        const openSurface = (open: () => void) => {
          clearDraftState();
          layout.closeDrawer();
          open();
        };
        if (targets.openOutliner && available.outliner) openSurface(() => route.openOutliner());
        else if (targets.openCanvas && available.canvas) openSurface(() => route.openCanvas());
        else if (targets.openBrowser && available.browser) openSurface(() => route.openBrowser());
        else if (targets.openExtensions && available.extensions) openSurface(() => route.openExtensions());
      }
    });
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
      onOpenSettings: () => goProviders(),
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
      onCommitMru: switchTarget,
      onMruStep,
    }),
  );
  $effect(() => startSshPrompts());
  $effect(() => nav.registerGlobal("newThread", openNewThread));
  $effect(() =>
    nav.registerGlobal("goIssues", () =>
      openRegion(() => route.openIssues(issuesStore.verify.length > 0 ? "verify" : "ready"), "issues"),
    ),
  );
  $effect(() => nav.registerGlobal("goVerify", () => openRegion(() => route.openIssues("verify"), "issues")));
  $effect(() =>
    outliner
      ? nav.registerGlobal("goOutliner", () =>
          openRegion(() => openOrFallback({ kind: "outliner" }, () => route.openOutliner())),
        )
      : undefined,
  );
  $effect(() =>
    canvas
      ? nav.registerGlobal("goCanvas", () =>
          openRegion(() => openOrFallback({ kind: "canvas" }, () => route.openCanvas())),
        )
      : undefined,
  );
  $effect(() => (onExit ? nav.registerGlobal("exit", () => onExit()) : undefined));
</script>

<!-- Focusable so the app can take the keyboard back from an editor. -->
<div
  class={cn(
    "relative grid grid-rows-[minmax(0,1fr)_auto] bg-background text-foreground outline-none",
    layout.sidebarDocked ? "grid-cols-[15rem_minmax(0,1fr)]" : "grid-cols-[minmax(0,1fr)]",
    embedded ? "h-full" : "h-dvh",
  )}
  tabindex="-1"
  data-app-root
  data-narrow={layout.narrow ? "" : undefined}
  data-sidebar-collapsed={layout.sidebarDocked ? undefined : ""}
  bind:this={root}
>
  {#if sidebarBody}
    <SidebarShell
      {hasOutliner}
      {hasCanvas}
      stageActive={customStageActive}
      activeSurface={stageActiveSurface}
      navExtra={sidebarNavExtra}
      onFocusBody={onFocusSidebarBody}
      onOpenSettings={goProviders}
      {onExit}
    >
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
        {@render sidebarBody()}
      </div>
    </SidebarShell>
  {:else}
    <Sidebar
      localId={id}
      {hasOutliner}
      {hasCanvas}
      stageActive={customStageActive}
      activeSurface={stageActiveSurface}
      navExtra={sidebarNavExtra}
      {onOpenSurface}
      onOpenSettings={goProviders}
      {onExit}
    />
  {/if}
  <main class="@container flex min-h-0 min-w-0 flex-col" bind:this={mainEl}>
    {#if customStageActive && stage}
      {@render stage({ overlayBlocking })}
    {:else}
      {#if outliner && outlinerMounted}
        <div
          class={cn("flex min-h-0 flex-1 flex-col", !outlinerActive && "hidden")}
          data-embedded-host={outlinerActive ? "active" : undefined}
        >
          {#if layout.mainHasLeadingChrome}<MainTopbar />{/if}
          {@render outliner({ active: outlinerActive })}
        </div>
      {/if}
      {#if canvas && canvasMounted}
        <div
          class={cn("flex min-h-0 flex-1 flex-col", !canvasActive && "hidden")}
          data-embedded-host={canvasActive ? "active" : undefined}
        >
          {#if layout.mainHasLeadingChrome}<MainTopbar />{/if}
          {@render canvas({ active: canvasActive })}
        </div>
      {/if}
      {#if browser && browserMounted}
        <div class={cn("flex min-h-0 flex-1 flex-col", !browserActive && "hidden")}>
          <MainTopbar>{@render browserHeader?.()}</MainTopbar>
          {@render browser({ active: browserActive, overlayBlocking })}
        </div>
      {/if}
      {#if extensions && extensionsActive}
        <div class="flex min-h-0 flex-1 flex-col">
          <MainTopbar>{@render extensionsHeader?.()}</MainTopbar>
          {@render extensions({ active: extensionsActive })}
        </div>
      {/if}
      {#if !outlinerActive && !canvasActive && !browserActive && !extensionsActive}
        {#if route.current.view === "issues"}
          <IssuesView
            tab={route.current.tab}
            initialIssueId={route.current.issueId}
            onSpawn={spawnIssue}
            onOpenThread={openIssueThread}
            onCapture={onCaptureScreenshot}
            {onRestartToUpdate}
          />
        {:else if id === null}
          {#if layout.mainHasLeadingChrome}<MainTopbar />{/if}
          <p class="grid flex-1 place-items-center text-muted-foreground">
            <Text text={copy("agents.app.looking")} />
          </p>
        {:else if route.current.view === "providers"}
          <ProvidersView localId={id} initialEnvironmentId={route.current.environmentId ?? null} />
        {:else if route.current.view === "thread" && threadMachine !== null}
          {#if threadMachineKnown}
            {#key `${threadMachine}/${route.current.threadId}`}
              <Thread environmentId={threadMachine} threadId={route.current.threadId} />
            {/key}
          {:else}
            {#if layout.mainHasLeadingChrome}<MainTopbar />{/if}
            <p class="grid flex-1 place-items-center text-muted-foreground">
              <Text text={copy(gaveUp ? "agents.app.machine_gone" : "agents.app.machine_waiting")} />
            </p>
          {/if}
        {:else}
          <NewThread
            localId={id}
            initialDraft={activeDraft}
            defaultChoice={newThreadDefaults}
            onChoiceCommitted={onNewThreadChoice}
            onThreadCreated={handleThreadCreated}
          />
        {/if}
      {/if}
    {/if}
  </main>
  {#if !connectionStatus.healthy}
    <div
      role="status"
      aria-live="polite"
      aria-label={connectionStatus.title}
      data-connection-indicator
      data-connection-state={connectionStatus.kind}
      class={cn(
        "pointer-events-none absolute left-3 z-30 inline-flex items-center gap-1.5 rounded-panel border bg-surface/95 px-2.5 py-1 text-2xs text-foreground shadow-sm backdrop-blur",
        showStatusChrome ? "bottom-8" : "bottom-3",
        connectionStatus.kind === "offline" ? "border-destructive/40" : "border-border",
      )}
    >
      {#if connectionStatus.kind === "offline"}
        <Icon name="wifi-off" class="size-3 shrink-0 text-destructive" strokeWidth={1.75} />
      {:else}
        <span class="size-1.5 shrink-0 animate-pulse rounded-full bg-draft motion-reduce:animate-none"></span>
      {/if}
      <span class="ui-trim text-muted-foreground">{connectionStatus.label}</span>
    </div>
  {/if}
  {#if showStatusChrome}<StatusLine />{/if}
</div>
{#if nav.help}<Help />{/if}
{#if nav.picker}<Picker picker={nav.picker} />{/if}
{#if mruStore.mode === "quick"}
  <QuickSwitcher
    targets={switchTargets}
    currentKey={currentSwitchKey}
    {hasOutliner}
    {hasCanvas}
    providers={paletteProviders}
    {paletteDestination}
    overlayBridge={quickSwitcherOverlay}
    onSelectTarget={switchTarget}
    onSplitTarget={onSplitThread
      ? (target: SwitchTarget) => {
          if (target.kind === "thread") onSplitThread(target.environmentId, target.threadId);
          else switchTarget(target);
        }
      : undefined}
    onSelectAction={handleQuickAction}
  />
{:else if mruStore.mode === "mru"}
  <MruSwitcher currentKey={currentSwitchKey} onCommit={switchTarget} />
{/if}

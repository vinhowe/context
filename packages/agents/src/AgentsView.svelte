<script lang="ts">
  import { setCopyStore } from "@context/dev-review";
  import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
  import { untrack } from "svelte";

  import AgentsMain from "./components/AgentsMain.svelte";
  import AgentsOverlays from "./components/AgentsOverlays.svelte";
  import ConnectionOverlay from "./components/ConnectionOverlay.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import StatusLine from "./components/StatusLine.svelte";
  import { startKeyboard } from "./keys/keyboard";
  import { nav } from "./keys/nav.svelte";
  import { useCopyStore } from "./lib/copy";
  import { seedDefaultSshPeers } from "./lib/defaultPeers";
  import { applyInitialTarget } from "./lib/initialTarget";
  import { formatIssueDraft, issuesStore, type Issue, type IssueThreadRef } from "./lib/issues.svelte";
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
    outliner,
    canvas,
    paletteProviders = [],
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
  const embeddedSurfaceActive = $derived((outlinerActive || canvasActive) && !layout.sidebarOverlay);
  const currentSwitchKey = $derived(routeSwitchKey(route.current, id));
  const switchTargets = $derived.by<SwitchTarget[]>(() => {
    const shells = new Map(knownMachines.map((machine) => [machine.id, shellView(machine.id)]));
    return [...buildThreadTargets(knownMachines, shells), ...buildIssueTargets(issuesStore.byId)];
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
      hasOutliner: outliner !== undefined,
      hasCanvas: canvas !== undefined,
      clearSpawning: () => (spawningIssue = null),
      setDraftSeed: (seed: AgentDraftSeed | null) => (draftSeed = seed),
    };
    untrack(() => applyInitialTarget(target));
  });

  // Mount embedded surfaces lazily on first visit and restore root focus when leaving them.
  $effect(() => {
    if (outlinerActive) outlinerMounted = true;
    if (canvasActive) canvasMounted = true;
    if (!outlinerActive && !canvasActive && document.activeElement?.closest("[data-embedded-surface]")) {
      nav.focusRoot();
    }
  });

  function handleSpawnIssue(issue: Issue): void {
    layout.closeDrawer();
    spawningIssue = issue;
    draftSeed = null;
    route.openNew();
    nav.focus("form");
  }

  function handleOpenIssueThread(ref: IssueThreadRef): void {
    layout.closeDrawer();
    route.openThread(ref.environmentId as EnvironmentId, ref.threadId as ThreadId);
    nav.focus("transcript");
  }

  function handleThreadCreated(envId: EnvironmentId, threadId: ThreadId): void {
    const linked = spawningIssue;
    spawningIssue = null;
    draftSeed = null;
    if (linked) void issuesStore.linkThread(linked.id, { environmentId: envId, threadId });
    onThreadCreated?.(envId, threadId);
  }

  function handleSwitchTarget(target: SwitchTarget): void {
    layout.closeDrawer();
    spawningIssue = null;
    draftSeed = null;
    if (target.kind === "thread") {
      route.openThread(target.environmentId, target.threadId);
      nav.focus("transcript");
    } else {
      route.openIssues(target.tab, target.issueId);
      nav.focus("issues");
    }
  }

  function handleQuickAction(action: QuickActionId): void {
    nav.run(action, 1);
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
      const surface = root.querySelector<HTMLElement>('[data-embedded-host="active"] [data-embedded-surface]');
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
      onCommitMru: handleSwitchTarget,
    }),
  );
  $effect(() => startSshPrompts());
  $effect(() =>
    nav.registerGlobal("newThread", () => {
      layout.closeDrawer();
      spawningIssue = null;
      draftSeed = null;
      route.openNew();
      nav.focus("form");
    }),
  );
  $effect(() =>
    nav.registerGlobal("goIssues", () => {
      layout.closeDrawer();
      route.openIssues(issuesStore.verify.length > 0 ? "verify" : "ready");
      nav.focus("issues");
    }),
  );
  $effect(() =>
    nav.registerGlobal("goVerify", () => {
      layout.closeDrawer();
      route.openIssues("verify");
      nav.focus("issues");
    }),
  );
  $effect(() =>
    outliner
      ? nav.registerGlobal("goOutliner", () => {
          layout.closeDrawer();
          route.openOutliner();
        })
      : undefined,
  );
  $effect(() =>
    canvas
      ? nav.registerGlobal("goCanvas", () => {
          layout.closeDrawer();
          route.openCanvas();
        })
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
  <Sidebar localId={id} {hasOutliner} {hasCanvas} {onExit} />
  <main class="@container flex min-h-0 min-w-0 flex-col" bind:this={mainEl}>
    <AgentsMain
      {id}
      {outliner}
      {outlinerMounted}
      {outlinerActive}
      {canvas}
      {canvasMounted}
      {canvasActive}
      {threadMachine}
      {threadMachineKnown}
      {gaveUp}
      {activeDraft}
      onSpawnIssue={handleSpawnIssue}
      onOpenIssueThread={handleOpenIssueThread}
      onThreadCreated={handleThreadCreated}
      {onCaptureScreenshot}
      {onRestartToUpdate}
    />
  </main>
  <ConnectionOverlay bottomOffset={!outlinerActive && !canvasActive} />
  {#if !outlinerActive && !canvasActive}<StatusLine />{/if}
</div>
<AgentsOverlays
  targets={switchTargets}
  currentKey={currentSwitchKey}
  {hasOutliner}
  {hasCanvas}
  {paletteProviders}
  onSelectTarget={handleSwitchTarget}
  onSelectAction={handleQuickAction}
/>

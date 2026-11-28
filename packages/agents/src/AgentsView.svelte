<script lang="ts">
  import { setCopyStore } from "@context/dev-review";
  import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
  import { untrack } from "svelte";

  import Help from "./components/Help.svelte";
  import IssuesView from "./components/IssuesView.svelte";
  import MainTopbar from "./components/MainTopbar.svelte";
  import MruSwitcher from "./components/MruSwitcher.svelte";
  import NewThread from "./components/NewThread.svelte";
  import Picker from "./components/Picker.svelte";
  import QuickSwitcher from "./components/QuickSwitcher.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import StatusLine from "./components/StatusLine.svelte";
  import Text from "./components/Text.svelte";
  import Thread from "./components/Thread.svelte";
  import { startKeyboard } from "./keys/keyboard";
  import { nav } from "./keys/nav.svelte";
  import { copy, useCopyStore, type CopyStore } from "./lib/copy";
  import { seedDefaultSshPeers } from "./lib/defaultPeers";
  import { formatIssueDraft, issuesStore, type BuildInfo, type Issue, type IssueThreadRef } from "./lib/issues.svelte";
  import { mainRegionForView } from "./lib/layout";
  import { layout, observeLayoutSizes, startLayoutKeys } from "./lib/layout.svelte";
  import { setLinkMeta } from "./lib/linkMeta";
  import { connectionPhase, environmentId, machines } from "./lib/machines";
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
  import type { AgentDraftSeed, AgentIssuesTarget, AgentThreadRef } from "./lib/types";
  import { cn } from "./lib/utils";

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
    onCaptureScreenshot,
    onThreadCreated,
    onRestartToUpdate,
    onExit,
    fetchLinkTitle,
    fetchLinkIcon,
  }: {
    embedded?: boolean | undefined;
    copyStore?: CopyStore | undefined;
    defaultSshPeers?: readonly string[] | undefined;
    issuesUrl?: string | undefined;
    buildCommit?: string | undefined;
    buildInfo?: BuildInfo | null | undefined;
    initialThread?: AgentThreadRef | null | undefined;
    initialDraft?: AgentDraftSeed | null | undefined;
    initialIssues?: AgentIssuesTarget | null | undefined;
    onCaptureScreenshot?: (() => Promise<{ bytes: Uint8Array; ext: string } | null>) | undefined;
    onThreadCreated?: ((environmentId: EnvironmentId, threadId: ThreadId) => void) | undefined;
    onRestartToUpdate?: (() => void) | undefined;
    onExit?: (() => void) | undefined;
    fetchLinkTitle?: ((url: string) => Promise<string | null>) | undefined;
    fetchLinkIcon?: ((url: string) => Promise<string | null>) | undefined;
  } = $props();

  untrack(() => {
    setCopyStore(useCopyStore(externalCopyStore));
    setLinkMeta({ fetchLinkTitle, fetchLinkIcon });
    setHashRouting(!embedded);
  });

  const id = $derived(environmentId());
  const phase = $derived(id === null ? "registering" : connectionPhase(id));
  const knownMachines = $derived(machines());
  const currentSwitchKey = $derived(routeSwitchKey(route.current, id));
  const switchTargets = $derived.by<SwitchTarget[]>(() => {
    const shells = new Map(knownMachines.map((machine) => [machine.id, shellView(machine.id)]));
    return [...buildThreadTargets(knownMachines, shells), ...buildIssueTargets(issuesStore.byId)];
  });

  /** An issue currently being spawned into a NewThread; cleared once the thread is created. */
  let spawningIssue = $state<Issue | null>(null);
  let draftSeed = $state<AgentDraftSeed | null>(null);
  const activeDraft = $derived<AgentDraftSeed | null>(spawningIssue ? formatIssueDraft(spawningIssue) : draftSeed);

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
    const issues = initialIssues;
    const thread = initialThread;
    const draft = initialDraft;
    untrack(() => {
      if (issues) {
        spawningIssue = null;
        draftSeed = null;
        const defaultTab = issues.tab ?? (issuesStore.verify.length > 0 ? "verify" : "ready");
        route.openIssues(defaultTab, issues.issueId);
        nav.focus("issues");
      } else if (thread) {
        spawningIssue = null;
        draftSeed = null;
        route.openThread(thread.environmentId, thread.threadId);
      } else if (draft) {
        spawningIssue = null;
        draftSeed = draft;
        route.openNew();
        nav.focus("form");
      }
    });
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
    const cleanup = startKeyboard(root);
    if (embedded) root.focus({ preventScroll: true });
    return cleanup;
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
  $effect(() => {
    if (layout.sidebarOverlay) nav.focus("sidebar");
    else if (!layout.sidebarVisible && nav.region === "sidebar") {
      nav.focus(mainRegionForView(route.current.view));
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
  <Sidebar localId={id} {phase} {onExit} />
  <main class="@container flex min-h-0 min-w-0 flex-col" bind:this={mainEl}>
    {#if route.current.view === "issues"}
      <IssuesView
        tab={route.current.tab}
        initialIssueId={route.current.issueId}
        onSpawn={handleSpawnIssue}
        onOpenThread={handleOpenIssueThread}
        onCapture={onCaptureScreenshot}
        {onRestartToUpdate}
      />
    {:else if id === null}
      {#if layout.mainHasLeadingChrome}<MainTopbar />{/if}
      <p class="grid flex-1 place-items-center text-muted-foreground">
        <Text text={copy("agents.app.looking")} />
      </p>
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
      <NewThread localId={id} initialDraft={activeDraft} onThreadCreated={handleThreadCreated} />
    {/if}
  </main>
  <StatusLine />
</div>
{#if nav.help}<Help />{/if}
{#if nav.picker}<Picker picker={nav.picker} />{/if}
{#if mruStore.mode === "quick"}
  <QuickSwitcher
    targets={switchTargets}
    currentKey={currentSwitchKey}
    onSelectTarget={handleSwitchTarget}
    onSelectAction={handleQuickAction}
  />
{:else if mruStore.mode === "mru"}
  <MruSwitcher currentKey={currentSwitchKey} onCommit={handleSwitchTarget} />
{/if}

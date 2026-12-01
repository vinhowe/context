<script lang="ts">
  // Dedicated Context window (#agents, main/agents-window.ts): mounts @context/agents on the
  // same Electron process and LiveStore as the Sidebar strip, with local t3@0.1.13 + neutron SSH,
  // embedded Outliner, and embedded native Canvas tab.
  import { onMount } from "svelte";
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import {
    AgentsView,
    mruStore,
    type AgentDraftSeed,
    type AgentIssuesTarget,
    type AgentThreadRef,
  } from "@context/agents";
  import type { CanvasHostConfig, LiveAppFrameBridge } from "@context/canvas-web/host";
  import type { BuildInfo } from "$shared/ipc";
  import type { Id } from "$shared/model";
  import { createCanvasPaletteBridge } from "./canvas-palette-provider";
  import { copyStore } from "./copy";
  import EmbeddedCanvas from "./EmbeddedCanvas.svelte";
  import EmbeddedOutliner from "./EmbeddedOutliner.svelte";
  import { createSidebarReviewTransport } from "./review";
  import UpdateBubble from "./UpdateBubble.svelte";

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
  let draftFor = $state<{ readonly entryId: Id; readonly title: string; readonly text: string } | null>(null);
  let issuesUrl = $state("");
  let canvasServer = $state<string | null>(null);
  let storeReady = $state(false);
  let buildInfo = $state<BuildInfo | null>(null);
  let outlinerNavSeq = 0;
  let canvasNavSeq = 0;

  const initialDraft = $derived<AgentDraftSeed | null>(
    draftFor ? { text: draftFor.text, entryTitle: draftFor.title } : null,
  );

  const liveFramesBridge: LiveAppFrameBridge = {
    syncFrames: (specs) => window.sidebar.canvasFramesSync([...specs]),
    onFramePaint: (cb) => window.sidebar.onCanvasFramePaint(cb),
    onFrameStatus: (cb) => window.sidebar.onCanvasFrameStatus(cb),
    onWidgetMessage: (cb) => window.sidebar.onCanvasFrameWidgetMsg(cb),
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

  onMount(() => {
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
    window.sidebar.onAgentsNavigate((target) => {
      if (target.kind === "thread") {
        draftFor = null;
        targetIssues = null;
        targetOutlinerSeq = null;
        targetCanvasSeq = null;
        targetThread = { environmentId: target.environmentId, threadId: target.threadId };
      } else if (target.kind === "draft") {
        targetThread = null;
        targetIssues = null;
        targetOutlinerSeq = null;
        targetCanvasSeq = null;
        draftFor = { entryId: target.entryId, title: target.title, text: target.text };
      } else if (target.kind === "issues") {
        targetThread = null;
        draftFor = null;
        targetOutlinerSeq = null;
        targetCanvasSeq = null;
        targetIssues = {
          ...(target.tab ? { tab: target.tab } : {}),
          ...(target.issueId ? { issueId: target.issueId } : {}),
        };
      } else if (target.kind === "outliner") {
        targetThread = null;
        draftFor = null;
        targetIssues = null;
        targetCanvasSeq = null;
        const seq = ++outlinerNavSeq;
        targetOutlinerSeq = seq;
        if (target.threadId) targetOutlinerThread = { id: target.threadId, seq };
      } else if (target.kind === "canvas") {
        targetThread = null;
        draftFor = null;
        targetIssues = null;
        targetOutlinerSeq = null;
        if (target.boardId) targetCanvasBoardId = target.boardId;
        targetCanvasSeq = ++canvasNavSeq;
      }
    });
    window.sidebar.agentsReady();
  });
</script>

<div class="relative h-screen w-screen overflow-hidden bg-background text-foreground">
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
    paletteProviders={[canvasPalette.provider]}
    onCaptureScreenshot={() => window.sidebar.reviewCapture()}
    onThreadCreated={handleThreadCreated}
    onRestartToUpdate={() => window.sidebar.restartToUpdate()}
    fetchLinkTitle={(url) => window.sidebar.linkTitle(url)}
    fetchLinkIcon={(url) => window.sidebar.linkIcon(url)}
  >
    {#snippet outliner({ active })}
      <EmbeddedOutliner {active} targetThread={targetOutlinerThread} />
    {/snippet}
    {#snippet canvas({ active })}
      {#if storeReady}
        <EmbeddedCanvas {active} hostConfig={canvasHostConfig} onActiveChange={canvasPalette.setActive} />
      {/if}
    {/snippet}
  </AgentsView>
  <UpdateBubble bottom={98} right={16} />
  <DevOverlay app="agents" transport={reviewTransport} anchor="bottom-right" offset={{ x: 16, y: 56 }} />
</div>

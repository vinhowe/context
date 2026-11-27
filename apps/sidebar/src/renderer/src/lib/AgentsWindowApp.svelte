<script lang="ts">
  // Dedicated Agents window (#agents, main/agents-window.ts): mounts @context/agents on the
  // same Electron process and LiveStore as the Sidebar strip, with local t3@0.1.13 + neutron SSH.
  import { onMount } from "svelte";
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import { AgentsView, type AgentDraftSeed, type AgentThreadRef } from "@context/agents";
  import type { Id } from "$shared/model";
  import { linkAgent } from "./actions";
  import { copyStore } from "./copy";
  import { createSidebarReviewTransport } from "./review";
  import { store } from "./store.svelte";

  const reviewTransport = createSidebarReviewTransport();
  setCopyStore(copyStore);

  if (navigator.userAgent.includes("Mac")) {
    document.documentElement.dataset.titlebar = "mac";
  }

  let targetThread = $state<AgentThreadRef | null>(null);
  let draftFor = $state<{ readonly entryId: Id; readonly title: string; readonly text: string } | null>(null);

  const initialDraft = $derived<AgentDraftSeed | null>(
    draftFor ? { text: draftFor.text, entryTitle: draftFor.title } : null,
  );

  function handleThreadCreated(environmentId: string, threadId: string): void {
    const pending = draftFor;
    targetThread = { environmentId, threadId };
    if (!pending) return;
    draftFor = null;
    void linkAgent(pending.entryId, { environmentId, threadId });
  }

  onMount(() => {
    void store.init();
    window.sidebar.onAgentsNavigate((target) => {
      if (target.kind === "thread") {
        draftFor = null;
        targetThread = { environmentId: target.environmentId, threadId: target.threadId };
      } else if (target.kind === "draft") {
        targetThread = null;
        draftFor = { entryId: target.entryId, title: target.title, text: target.text };
      }
    });
  });
</script>

<div class="relative h-screen w-screen overflow-hidden bg-background text-foreground">
  <AgentsView
    embedded={true}
    {copyStore}
    defaultSshPeers={["neutron"]}
    initialThread={targetThread}
    {initialDraft}
    onThreadCreated={handleThreadCreated}
  />
  <DevOverlay app="agents" transport={reviewTransport} anchor="bottom-right" offset={{ x: 16, y: 56 }} />
</div>

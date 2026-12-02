<script lang="ts">
  import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
  import type { Snippet } from "svelte";

  import { copy } from "../lib/copy";
  import type { Issue, IssueThreadRef } from "../lib/issues.svelte";
  import { layout } from "../lib/layout.svelte";
  import { route } from "../lib/route.svelte";
  import type { AgentDraftSeed } from "../lib/types";
  import { cn } from "@context/ui";
  import IssuesView from "./IssuesView.svelte";
  import MainTopbar from "./MainTopbar.svelte";
  import NewThread from "./NewThread.svelte";
  import Text from "./Text.svelte";
  import Thread from "./Thread.svelte";

  const {
    id,
    outliner,
    outlinerMounted,
    outlinerActive,
    canvas,
    canvasMounted = false,
    canvasActive = false,
    browserHeader,
    browser,
    browserMounted = false,
    browserActive = false,
    overlayBlocking = false,
    extensionsHeader,
    extensions,
    extensionsActive = false,
    threadMachine,
    threadMachineKnown,
    gaveUp,
    activeDraft,
    onSpawnIssue,
    onOpenIssueThread,
    onThreadCreated,
    onCaptureScreenshot,
    onRestartToUpdate,
  }: {
    id: EnvironmentId | null;
    outliner?: Snippet<[{ active: boolean }]> | undefined;
    outlinerMounted: boolean;
    outlinerActive: boolean;
    canvas?: Snippet<[{ active: boolean }]> | undefined;
    canvasMounted?: boolean | undefined;
    canvasActive?: boolean | undefined;
    browserHeader?: Snippet | undefined;
    browser?: Snippet<[{ active: boolean; overlayBlocking: boolean }]> | undefined;
    browserMounted?: boolean | undefined;
    browserActive?: boolean | undefined;
    overlayBlocking?: boolean | undefined;
    extensionsHeader?: Snippet | undefined;
    extensions?: Snippet<[{ active: boolean }]> | undefined;
    extensionsActive?: boolean | undefined;
    threadMachine: EnvironmentId | null;
    threadMachineKnown: boolean;
    gaveUp: boolean;
    activeDraft: AgentDraftSeed | null;
    onSpawnIssue: (issue: Issue) => void;
    onOpenIssueThread: (ref: IssueThreadRef) => void;
    onThreadCreated: (envId: EnvironmentId, threadId: ThreadId) => void;
    onCaptureScreenshot?: (() => Promise<{ bytes: Uint8Array; ext: string } | null>) | undefined;
    onRestartToUpdate?: (() => void) | undefined;
  } = $props();
</script>

{#if outliner && outlinerMounted}
  <div
    class={cn("flex min-h-0 flex-1 flex-col", !outlinerActive && "hidden")}
    data-embedded-host={outlinerActive ? "active" : undefined}
  >
    <MainTopbar>
      <span class="truncate text-xs font-semibold tracking-tight">
        <Text text={copy("agents.region.outliner")} />
      </span>
    </MainTopbar>
    {@render outliner({ active: outlinerActive })}
  </div>
{/if}
{#if canvas && canvasMounted}
  <div
    class={cn("flex min-h-0 flex-1 flex-col", !canvasActive && "hidden")}
    data-embedded-host={canvasActive ? "active" : undefined}
  >
    <MainTopbar>
      <span class="truncate text-xs font-semibold tracking-tight">
        <Text text={copy("agents.region.canvas")} />
      </span>
    </MainTopbar>
    {@render canvas({ active: canvasActive })}
  </div>
{/if}
{#if browser && browserMounted}
  <div class={cn("flex min-h-0 flex-1 flex-col", !browserActive && "hidden")}>
    <MainTopbar>
      {@render browserHeader?.()}
    </MainTopbar>
    {@render browser({ active: browserActive, overlayBlocking })}
  </div>
{/if}
{#if extensions && extensionsActive}
  <div class="flex min-h-0 flex-1 flex-col">
    <MainTopbar>
      {@render extensionsHeader?.()}
    </MainTopbar>
    {@render extensions({ active: extensionsActive })}
  </div>
{/if}
{#if !outlinerActive && !canvasActive && !browserActive && !extensionsActive}
  {#if route.current.view === "issues"}
    <IssuesView
      tab={route.current.tab}
      initialIssueId={route.current.issueId}
      onSpawn={onSpawnIssue}
      onOpenThread={onOpenIssueThread}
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
    <NewThread localId={id} initialDraft={activeDraft} {onThreadCreated} />
  {/if}
{/if}

<script lang="ts">
  import { setCopyStore } from "@context/dev-review";
  import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
  import { untrack } from "svelte";

  import Help from "./components/Help.svelte";
  import NewThread from "./components/NewThread.svelte";
  import Picker from "./components/Picker.svelte";
  import ServerConnect from "./components/ServerConnect.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import StatusLine from "./components/StatusLine.svelte";
  import Text from "./components/Text.svelte";
  import Thread from "./components/Thread.svelte";
  import { startKeyboard } from "./keys/keyboard";
  import { nav } from "./keys/nav.svelte";
  import { copy, useCopyStore, type CopyStore } from "./lib/copy";
  import { connectionPhase, environmentId, machines } from "./lib/machines";
  import { route, setHashRouting } from "./lib/route.svelte";
  import { isCustomServerMode } from "./lib/serverConfig";
  import { startSshPrompts } from "./lib/sshPrompts";
  import type { AgentDraftSeed, AgentThreadRef } from "./lib/types";
  import { cn } from "./lib/utils";

  const {
    embedded = false,
    copyStore: externalCopyStore,
    initialThread = null,
    initialDraft = null,
    onThreadCreated,
    onExit,
  }: {
    embedded?: boolean | undefined;
    copyStore?: CopyStore | undefined;
    initialThread?: AgentThreadRef | null | undefined;
    initialDraft?: AgentDraftSeed | null | undefined;
    onThreadCreated?: ((environmentId: EnvironmentId, threadId: ThreadId) => void) | undefined;
    onExit?: (() => void) | undefined;
  } = $props();

  untrack(() => {
    setCopyStore(useCopyStore(externalCopyStore));
    setHashRouting(!embedded);
  });

  const id = $derived(environmentId());
  const phase = $derived(id === null ? "registering" : connectionPhase(id));
  const customServer = $derived(embedded || isCustomServerMode());
  const blocked = $derived(phase === "blocked" || phase === "unauthorized" || phase === "failed");
  let showServerConfig = $state(false);

  /** The open thread's machine; saved machines register a moment after this app's own. */
  const threadMachine = $derived(route.current.view === "thread" ? (route.current.environmentId ?? id) : null);
  const threadMachineKnown = $derived(machines().some((machine) => machine.id === threadMachine));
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
    setHashRouting(!embedded);
    return () => setHashRouting(true);
  });

  $effect(() => {
    if (initialThread) {
      showServerConfig = false;
      route.openThread(initialThread.environmentId, initialThread.threadId);
    } else if (initialDraft) {
      showServerConfig = false;
      route.openNew();
      nav.focus("form");
    }
  });

  let root: HTMLDivElement;

  $effect(() => {
    const cleanup = startKeyboard(root);
    if (embedded) root.focus({ preventScroll: true });
    return cleanup;
  });
  $effect(() => startSshPrompts());
  $effect(() =>
    nav.registerGlobal("newThread", () => {
      showServerConfig = false;
      route.openNew();
      nav.focus("form");
    }),
  );
  $effect(() => (onExit ? nav.registerGlobal("exit", () => onExit()) : undefined));
</script>

<!-- Focusable so the app can take the keyboard back from an editor. -->
<div
  class={cn(
    "grid grid-cols-[15rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] bg-background text-foreground outline-none",
    embedded ? "h-full" : "h-dvh",
  )}
  tabindex="-1"
  data-app-root
  bind:this={root}
>
  {#if id === null}
    {#if customServer}
      <main class="col-span-2 grid place-items-center p-4">
        <ServerConnect {phase} connected={false} {onExit} />
      </main>
    {:else}
      <main class="col-span-2 grid place-items-center text-muted-foreground">
        <Text text={copy("agents.app.looking")} />
      </main>
    {/if}
  {:else}
    <Sidebar
      localId={id}
      {phase}
      {onExit}
      onServerConfig={customServer
        ? () => {
            showServerConfig = !showServerConfig;
          }
        : undefined}
    />
    <main class="flex min-h-0 min-w-0 flex-col">
      {#if customServer && (showServerConfig || blocked)}
        <div class="grid flex-1 place-items-center p-4">
          <ServerConnect
            {phase}
            connected={true}
            onDismiss={blocked
              ? undefined
              : () => {
                  showServerConfig = false;
                }}
          />
        </div>
      {:else if route.current.view === "thread" && threadMachine !== null}
        {#if threadMachineKnown}
          {#key `${threadMachine}/${route.current.threadId}`}
            <Thread environmentId={threadMachine} threadId={route.current.threadId} />
          {/key}
        {:else}
          <p class="grid flex-1 place-items-center text-muted-foreground">
            <Text text={copy(gaveUp ? "agents.app.machine_gone" : "agents.app.machine_waiting")} />
          </p>
        {/if}
      {:else}
        <NewThread localId={id} {initialDraft} {onThreadCreated} />
      {/if}
    </main>
  {/if}
  <StatusLine />
</div>
{#if nav.help}<Help />{/if}
{#if nav.picker}<Picker picker={nav.picker} />{/if}

<script lang="ts">
  import { DevOverlay, setCopyStore } from "@context/dev-review";

  import Help from "./components/Help.svelte";
  import NewThread from "./components/NewThread.svelte";
  import Picker from "./components/Picker.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import StatusLine from "./components/StatusLine.svelte";
  import Text from "./components/Text.svelte";
  import Thread from "./components/Thread.svelte";
  import { startKeyboard } from "./keys/keyboard";
  import { nav } from "./keys/nav.svelte";
  import { copy, copyStore } from "./lib/copy";
  import { route } from "./lib/route.svelte";
  import { connectionPhase, environmentId, machines } from "./lib/machines";
  import { startSshPrompts } from "./lib/sshPrompts";

  const id = $derived(environmentId());
  const phase = $derived(id === null ? "registering" : connectionPhase(id));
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

  setCopyStore(copyStore);

  let root: HTMLDivElement;

  $effect(() => startKeyboard(root));
  $effect(() => startSshPrompts());
  $effect(() =>
    nav.registerGlobal("newThread", () => {
      route.openNew();
      nav.focus("form");
    }),
  );
</script>

<!-- Focusable so the app can take the keyboard back from an editor. -->
<div
  class="grid h-dvh grid-cols-[15rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] outline-none"
  tabindex="-1"
  data-app-root
  bind:this={root}
>
  {#if id === null}
    <main class="col-span-2 grid place-items-center text-muted-foreground">
      <Text text={copy("agents.app.looking")} />
    </main>
  {:else}
    <Sidebar localId={id} {phase} />
    <main class="flex min-h-0 min-w-0 flex-col">
      {#if route.current.view === "thread" && threadMachine !== null}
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
        <NewThread localId={id} />
      {/if}
    </main>
  {/if}
  <StatusLine />
</div>
{#if nav.help}<Help />{/if}
{#if nav.picker}<Picker picker={nav.picker} />{/if}
{#if import.meta.env.DEV}<DevOverlay app="agents" anchor="bottom-right" offset={{ x: 16, y: 56 }} />{/if}

<script lang="ts">
  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { machineNote } from "../lib/formItems";
  import Text from "./Text.svelte";
  import { reveal } from "../keys/reveal";
  import { route } from "../lib/route.svelte";
  import { archiveThread, shellView, type EnvironmentId, type ThreadId, type ThreadShell } from "../lib/t3";
  import { connectionPhase, machines } from "../lib/machines";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import ListChecks from "@lucide/svelte/icons/list-checks";
  import Plus from "@lucide/svelte/icons/plus";

  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { issuesStore } from "../lib/issues.svelte";
  import { cn } from "../lib/utils";
  import StatusDot from "./StatusDot.svelte";

  /** This app's own machine, where an old link without a machine points. */
  const {
    localId,
    phase,
    onExit,
  }: {
    localId: EnvironmentId | null;
    phase: string;
    onExit?: (() => void) | undefined;
  } = $props();

  /** A thread's cursor id: thread ids are only unique on their machine. */
  const key = (environmentId: EnvironmentId, threadId: ThreadId) => `${environmentId}/${threadId}`;
  interface Entry {
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly thread: ThreadShell;
  }

  const opened = $derived.by(() => {
    if (route.current.view !== "thread") return null;
    const env = route.current.environmentId ?? localId;
    return env === null ? null : key(env, route.current.threadId);
  });

  /** Each machine with its projects and their threads, most recently active first. */
  const sections = $derived(
    machines().map((machine) => {
      const shell = shellView(machine.id);
      return {
        machine,
        phase: connectionPhase(machine.id),
        status: shell.status,
        groups: shell.projects
          .filter((project) => !project.archivedAt)
          .map((project) => ({
            project,
            entries: shell.threads
              .filter((thread) => thread.projectId === project.id)
              .toSorted((a, b) => activity(b) - activity(a))
              .map((thread): Entry => ({ key: key(machine.id, thread.id), environmentId: machine.id, thread })),
          })),
      };
    }),
  );
  const several = $derived(sections.length > 1);
  /** Every thread in screen order: the cursor's list and the order J and K walk. */
  const order = $derived(sections.flatMap((section) => section.groups.flatMap((g) => g.entries)));
  const ids = $derived(order.map((entry) => entry.key));
  const cursor = $derived(nav.cursor("sidebar"));
  const active = $derived(nav.isActive("sidebar"));

  let list: HTMLElement;

  function activity(thread: ThreadShell): number {
    const at = thread.latestRunRequestedAt ?? thread.latestRunStartedAt;
    return at ? at.epochMilliseconds : 0;
  }

  function open(id: string) {
    const entry = order.find((candidate) => candidate.key === id);
    if (entry) route.openThread(entry.environmentId, entry.thread.id);
  }

  function archive(id: string | null) {
    const entry = order.find((candidate) => candidate.key === id);
    if (!entry) return;
    const thread = entry.thread;
    nav.ask(copy("agents.sidebar.archive_ask", { title: thread.title }), () => {
      archiveThread(entry.environmentId, thread.id).then(
        () => {
          if (opened === entry.key) route.openNew();
          nav.message = copy("agents.sidebar.archived", { title: thread.title });
        },
        (cause: unknown) => {
          const error = cause instanceof Error ? cause.message : String(cause);
          nav.message = copy("agents.sidebar.archive_failed", { error });
        },
      );
    });
  }

  /** Opens the thread `delta` places from the open one; from no open thread, starts at the end. */
  function step(delta: number) {
    if (ids.length === 0) return;
    const from = opened === null ? -1 : ids.indexOf(opened);
    const start = from === -1 ? (delta > 0 ? -1 : ids.length) : from;
    const id = ids[Math.max(0, Math.min(ids.length - 1, start + delta))];
    if (id === undefined) return;
    open(id);
    reveal(list, id);
  }

  $effect(() =>
    nav.register("sidebar", {
      ids: () => ids,
      reveal: (id) => reveal(list, id),
      actions: {
        open: (id) => {
          if (id === null) return;
          open(id);
          nav.focus("transcript");
        },
        preview: (id) => id !== null && open(id),
        archive,
      },
    }),
  );
  $effect(() => nav.registerGlobal("threadNext", (count) => step(count)));
  $effect(() => nav.registerGlobal("threadPrevious", (count) => step(-count)));

  // The cursor starts on the open thread and moves to each thread that opens, once it is listed.
  let placedFor: string | null = null;
  $effect(() => {
    if (opened === null || opened === placedFor || !ids.includes(opened)) return;
    placedFor = opened;
    nav.place("sidebar", opened);
  });
</script>

<nav
  class="flex min-h-0 flex-col border-r bg-sidebar text-sidebar-foreground"
  data-active={active || undefined}
  onpointerdown={() => nav.focus("sidebar")}
>
  <header
    class="drag-region flex h-(--topbar-height) shrink-0 items-center justify-between gap-2 border-b pr-3 pl-(--desktop-window-controls-inset,0.75rem)"
  >
    <div class="flex min-w-0 items-center gap-1.5">
      {#if onExit}
        <Button
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          title={plain(copy("agents.keys.exit"))}
          data-action="exit-agents"
          onclick={onExit}
        >
          <ArrowLeft />
        </Button>
      {/if}
      <span class="truncate text-xs font-semibold tracking-tight whitespace-nowrap">
        <Text text={copy("agents.app.title")} />
      </span>
    </div>
    <div class="flex shrink-0 items-center gap-1.5">
      <span
        class="flex shrink-0 items-center gap-1.5 text-[0.625rem] whitespace-nowrap text-muted-foreground"
        title={plain(copy("agents.sidebar.connection", { phase }))}
      >
        <span class={cn("size-1.5", phase === "connected" ? "bg-emerald-500" : "animate-pulse bg-amber-500")}></span>
        <!-- Only a problem is worth the words; connected is the dot alone. -->
        {#if phase !== "connected"}{phase}{/if}
      </span>
    </div>
  </header>
  <div class="flex flex-col gap-1.5 p-2">
    <Button
      variant={route.current.view === "new" ? "secondary" : "outline"}
      size="sm"
      class="w-full justify-between"
      tabindex={-1}
      aria-current={route.current.view === "new" ? "page" : undefined}
      data-action="new-thread"
      onclick={() => nav.run("newThread", 1)}
    >
      <span class="flex items-center gap-1.5"><Plus /><Text text={copy("agents.sidebar.new_thread")} /></span>
      <Kbd>gn</Kbd>
    </Button>
    <Button
      variant={route.current.view === "issues" ? "secondary" : "ghost"}
      size="sm"
      class="w-full justify-between"
      tabindex={-1}
      aria-current={route.current.view === "issues" ? "page" : undefined}
      data-action="go-issues"
      onclick={() => nav.run("goIssues", 1)}
    >
      <span class="flex items-center gap-1.5">
        <ListChecks />
        <span><Text text={copy("agents.region.issues")} /></span>
        {#if issuesStore.verify.length > 0}
          <span class="rounded bg-amber-500/15 px-1 font-mono text-[0.625rem] text-amber-600 dark:text-amber-400">
            {issuesStore.verify.length}v
          </span>
        {/if}
        {#if issuesStore.ready.length > 0}
          <span class="font-mono text-[0.625rem] text-muted-foreground">{issuesStore.ready.length}</span>
        {/if}
      </span>
      <Kbd>gi</Kbd>
    </Button>
  </div>
  <div class="min-h-0 flex-1 overflow-y-auto pb-3" bind:this={list}>
    {#each sections as section (section.machine.id)}
      <div data-machine={section.machine.id}>
        {#if several}
          <h2
            class="mt-2 flex items-center gap-1.5 border-y bg-sidebar-accent/40 px-3 py-1 text-[0.6875rem] font-semibold"
            title={[section.machine.label, plain(machineNote(section.machine)), section.phase].join(", ")}
          >
            <span
              class={cn(
                "size-1.5 shrink-0",
                section.phase === "connected" ? "bg-emerald-500" : "animate-pulse bg-amber-500",
              )}
            ></span>
            <span class="truncate">{section.machine.label}</span>
            <span class="ml-auto shrink-0 truncate font-normal text-muted-foreground">
              {#if section.phase === "connected"}<Text text={machineNote(section.machine)} />{:else}{section.phase}{/if}
            </span>
          </h2>
        {/if}
        {#each section.groups as { project, entries } (project.id)}
          <section class="mt-2">
            <h3
              class="truncate px-3 pb-1 text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase"
              title={project.workspaceRoot}
            >
              {project.title}
            </h3>
            {#each entries as entry (entry.key)}
              <button
                class={cn(
                  "flex h-7 w-full items-center gap-2 border-l-2 border-transparent px-2.5 text-left text-xs hover:bg-sidebar-accent/60",
                  entry.key === opened && "bg-sidebar-accent text-sidebar-accent-foreground",
                  entry.key === cursor && (active ? "border-primary" : "border-muted-foreground/40"),
                )}
                data-nav-id={entry.key}
                data-cursor={entry.key === cursor || undefined}
                tabindex="-1"
                onclick={() => {
                  nav.point("sidebar", entry.key);
                  open(entry.key);
                }}
              >
                <StatusDot status={entry.thread.status} />
                <span class="truncate">{entry.thread.title}</span>
              </button>
            {:else}
              <p class="px-3 py-1 text-muted-foreground"><Text text={copy("agents.sidebar.no_threads")} /></p>
            {/each}
          </section>
        {:else}
          <p class="px-3 py-2 text-muted-foreground">
            <Text text={copy(section.status === "live" ? "agents.sidebar.no_projects" : "agents.loading")} />
          </p>
        {/each}
      </div>
    {:else}
      <p class="px-3 py-2 text-muted-foreground">
        <Text text={copy("agents.loading")} />
      </p>
    {/each}
  </div>
</nav>

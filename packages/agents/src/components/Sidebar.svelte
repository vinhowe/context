<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import ListChecks from "@lucide/svelte/icons/list-checks";
  import Plus from "@lucide/svelte/icons/plus";
  import { SvelteSet } from "svelte/reactivity";

  import { nav } from "../keys/nav.svelte";
  import { reveal } from "../keys/reveal";
  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { copy, plain } from "../lib/copy";
  import { machineNote } from "../lib/formItems";
  import { issuesStore } from "../lib/issues.svelte";
  import { connectionPhase, machines } from "../lib/machines";
  import { route } from "../lib/route.svelte";
  import {
    buildProjectGroups,
    buildSidebarNav,
    isArchiveSectionKey,
    threadNavKey,
    type SidebarMachineSection,
    type SidebarThreadEntry,
  } from "../lib/sidebarSections";
  import { shellView, type EnvironmentId } from "../lib/t3";
  import { performArchive, performRename, performUnarchive, runThreadMenuAction } from "../lib/threadActions";
  import type { ThreadMenuActionId } from "../lib/threadContextMenu";
  import { cn } from "../lib/utils";
  import SidebarProject from "./SidebarProject.svelte";
  import Text from "./Text.svelte";
  import ThreadContextMenu from "./ThreadContextMenu.svelte";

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

  /** Collapsed by default; tracks expanded per-project Archived sections by `archiveKey`. */
  const expandedArchives = new SvelteSet<string>();

  let contextMenu = $state<{ readonly entry: SidebarThreadEntry; readonly x: number; readonly y: number } | null>(null);
  let renamingKey = $state<string | null>(null);

  const opened = $derived.by(() => {
    if (route.current.view !== "thread") return null;
    const env = route.current.environmentId ?? localId;
    return env === null ? null : threadNavKey(env, route.current.threadId);
  });

  /** Each machine with its projects and active/archived threads, most recently active first. */
  const sections = $derived<readonly SidebarMachineSection[]>(
    machines().map((machine) => {
      const shell = shellView(machine.id);
      return {
        machine,
        phase: connectionPhase(machine.id),
        status: shell.status,
        groups: buildProjectGroups(machine.id, shell.projects, shell.threads, shell.archivedThreads),
      };
    }),
  );
  const several = $derived(sections.length > 1);
  const navIndex = $derived(buildSidebarNav(sections, expandedArchives));
  const ids = $derived(navIndex.navIds);
  const threadIds = $derived(navIndex.visibleThreads.map((entry) => entry.key));
  const cursor = $derived(nav.cursor("sidebar"));
  const active = $derived(nav.isActive("sidebar"));

  let list: HTMLElement;

  function toggleArchiveSection(archiveKey: string) {
    if (expandedArchives.has(archiveKey)) expandedArchives.delete(archiveKey);
    else expandedArchives.add(archiveKey);
  }

  function openEntry(entry: SidebarThreadEntry) {
    route.openThread(entry.environmentId, entry.thread.id);
  }

  function openById(id: string) {
    const entry = navIndex.threadsByKey.get(id);
    if (entry) openEntry(entry);
  }

  function archiveWithConfirm(id: string | null) {
    const entry = id ? navIndex.threadsByKey.get(id) : undefined;
    if (!entry || entry.archived) return;
    nav.ask(copy("agents.sidebar.archive_ask", { title: entry.thread.title }), () => performArchive(entry, opened));
  }

  function unarchiveById(id: string | null) {
    const entry = id ? navIndex.threadsByKey.get(id) : undefined;
    if (entry?.archived) performUnarchive(entry);
  }

  function startRenameById(id: string | null) {
    const entry = id ? navIndex.threadsByKey.get(id) : undefined;
    if (!entry) return;
    contextMenu = null;
    renamingKey = entry.key;
  }

  function openContextMenu(entry: SidebarThreadEntry, event: MouseEvent) {
    event.preventDefault();
    renamingKey = null;
    nav.point("sidebar", entry.key);
    contextMenu = { entry, x: event.clientX, y: event.clientY };
  }

  function handleMenuAction(action: ThreadMenuActionId) {
    if (!contextMenu) return;
    runThreadMenuAction(action, contextMenu.entry, opened, (key) => {
      renamingKey = key;
    });
  }

  function commitRename(entry: SidebarThreadEntry, nextTitle: string) {
    renamingKey = null;
    performRename(entry, nextTitle);
  }

  /** Opens the visible thread `delta` places from the open one; from no open thread, starts at the end. */
  function step(delta: number) {
    if (threadIds.length === 0) return;
    const from = opened === null ? -1 : threadIds.indexOf(opened);
    const start = from === -1 ? (delta > 0 ? -1 : threadIds.length) : from;
    const id = threadIds[Math.max(0, Math.min(threadIds.length - 1, start + delta))];
    if (id === undefined) return;
    openById(id);
    reveal(list, id);
  }

  $effect(() =>
    nav.register("sidebar", {
      ids: () => ids,
      reveal: (id) => reveal(list, id),
      actions: {
        open: (id) => {
          if (id === null) return;
          if (isArchiveSectionKey(id)) toggleArchiveSection(id);
          else {
            openById(id);
            nav.focus("transcript");
          }
        },
        preview: (id) => {
          if (id === null) return;
          if (isArchiveSectionKey(id)) toggleArchiveSection(id);
          else openById(id);
        },
        rename: startRenameById,
        archive: archiveWithConfirm,
        unarchive: unarchiveById,
      },
    }),
  );
  $effect(() => nav.registerGlobal("threadNext", (count) => step(count)));
  $effect(() => nav.registerGlobal("threadPrevious", (count) => step(-count)));

  // Auto-expand a project's Archived section if an archived thread is opened directly.
  $effect(() => {
    if (opened === null) return;
    const archiveKey = navIndex.archiveKeyByThread.get(opened);
    if (archiveKey && !expandedArchives.has(archiveKey)) expandedArchives.add(archiveKey);
  });

  // Close transient menu or inline rename if its target thread disappears.
  $effect(() => {
    if (contextMenu && !navIndex.threadsByKey.has(contextMenu.entry.key)) contextMenu = null;
    if (renamingKey && !navIndex.threadsByKey.has(renamingKey)) renamingKey = null;
  });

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
          {@const note = machineNote(section.machine)}
          {@const meta = section.phase === "connected" ? note : section.phase}
          <h2
            class="mt-2 flex items-center gap-1.5 border-y bg-sidebar-accent/40 px-3 py-1 text-[0.6875rem] font-semibold"
            title={[section.machine.label, note, section.phase].filter(Boolean).join(", ")}
          >
            <span
              class={cn(
                "size-1.5 shrink-0",
                section.phase === "connected" ? "bg-emerald-500" : "animate-pulse bg-amber-500",
              )}
            ></span>
            <span class="truncate">{section.machine.label}</span>
            {#if meta}
              <span class="ml-auto shrink-0 truncate font-normal text-muted-foreground">{meta}</span>
            {/if}
          </h2>
        {/if}
        {#each section.groups as group (group.project.id)}
          <SidebarProject
            {group}
            {opened}
            {cursor}
            {active}
            archiveExpanded={expandedArchives.has(group.archiveKey)}
            {renamingKey}
            menuTargetKey={contextMenu?.entry.key ?? null}
            onOpenThread={(entry: SidebarThreadEntry) => {
              nav.point("sidebar", entry.key);
              openEntry(entry);
            }}
            onToggleArchive={(archiveKey: string) => {
              nav.point("sidebar", archiveKey);
              toggleArchiveSection(archiveKey);
            }}
            onUnarchive={performUnarchive}
            onContextMenu={openContextMenu}
            onCommitRename={commitRename}
            onCancelRename={() => (renamingKey = null)}
          />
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
  {#if contextMenu}
    <ThreadContextMenu
      entry={contextMenu.entry}
      x={contextMenu.x}
      y={contextMenu.y}
      onSelect={handleMenuAction}
      onClose={() => (contextMenu = null)}
    />
  {/if}
</nav>

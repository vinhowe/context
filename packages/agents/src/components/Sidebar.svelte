<script lang="ts">
  import { Button, Icon, Tooltip, cn, watch } from "@context/ui";
  import type { Snippet } from "svelte";
  import { SvelteSet } from "svelte/reactivity";

  import { nav } from "../keys/nav.svelte";
  import { reveal } from "../keys/reveal";
  import { copy, plain } from "../lib/copy";
  import { machineNote } from "../lib/formItems";
  import { layout } from "../lib/layout.svelte";
  import { connectionPhase, machines } from "../lib/machines";
  import { route } from "../lib/route.svelte";
  import {
    buildProjectGroups,
    buildSidebarNav,
    isArchiveSectionKey,
    sortMachineSections,
    threadNavKey,
    type SidebarMachineSection,
    type SidebarThreadEntry,
  } from "../lib/sidebarSections";
  import { shellView, threadQuestionPreview, type EnvironmentId } from "../lib/t3";
  import { performArchive, performRename, performUnarchive, runThreadMenuAction } from "../lib/threadActions";
  import type { ThreadMenuActionId } from "../lib/threadContextMenu";
  import { localVisitedAt } from "../lib/threadVisits.svelte";
  import type { AgentSurfaceIntent } from "../lib/types";
  import SidebarProject from "./SidebarProject.svelte";
  import SidebarShell from "./SidebarShell.svelte";
  import Text from "./Text.svelte";
  import ThreadContextMenu from "./ThreadContextMenu.svelte";

  /** Standalone agent thread-list sidebar built on `SidebarShell`. */
  const {
    localId,
    hasOutliner = false,
    hasCanvas = false,
    stageActive = false,
    activeSurface = null,
    navExtra,
    onOpenSurface,
    onOpenSettings,
    onExit,
  }: {
    localId: EnvironmentId | null;
    hasOutliner?: boolean | undefined;
    hasCanvas?: boolean | undefined;
    stageActive?: boolean | undefined;
    activeSurface?: AgentSurfaceIntent | null | undefined;
    navExtra?: Snippet | undefined;
    onOpenSurface?: ((intent: AgentSurfaceIntent) => void) | undefined;
    onOpenSettings?: ((environmentId?: EnvironmentId) => void) | undefined;
    onExit?: (() => void) | undefined;
  } = $props();

  /** Collapsed by default; tracks expanded per-project Archived sections by `archiveKey`. */
  const expandedArchives = new SvelteSet<string>();

  let contextMenu = $state<{ readonly entry: SidebarThreadEntry; readonly x: number; readonly y: number } | null>(null);
  let renamingKey = $state<string | null>(null);

  const opened = $derived.by(() => {
    if (stageActive) {
      return activeSurface?.kind === "thread"
        ? threadNavKey(activeSurface.environmentId, activeSurface.threadId)
        : null;
    }
    if (route.current.view !== "thread") return null;
    const env = route.current.environmentId ?? localId;
    return env === null ? null : threadNavKey(env, route.current.threadId);
  });

  /** Each machine with its projects and active/archived threads, most recently active first. */
  const sections = $derived<readonly SidebarMachineSection[]>(
    sortMachineSections(
      machines().map((machine) => {
        const shell = shellView(machine.id);
        const phase = connectionPhase(machine.id);
        return {
          machine,
          phase,
          status: shell.status,
          groups: buildProjectGroups(machine.id, shell.projects, shell.threads, shell.archivedThreads, {
            connectionPhase: phase,
            subagentPendingRequests: shell.subagentPendingRequests,
            localVisitedAt,
            questionPreview: threadQuestionPreview,
          }),
        };
      }),
    ),
  );
  const several = $derived(sections.length > 1);
  const navIndex = $derived(buildSidebarNav(sections, expandedArchives));
  const ids = $derived(navIndex.navIds);
  const threadIds = $derived(navIndex.visibleThreads.map((entry) => entry.key));
  const cursor = $derived(nav.cursor("sidebar"));
  const active = $derived(nav.isActive("sidebar"));

  let list: HTMLElement | undefined = $state();

  function toggleArchiveSection(archiveKey: string) {
    if (expandedArchives.has(archiveKey)) expandedArchives.delete(archiveKey);
    else expandedArchives.add(archiveKey);
  }

  function openEntry(entry: SidebarThreadEntry) {
    if (onOpenSurface) {
      onOpenSurface({ kind: "thread", environmentId: entry.environmentId, threadId: entry.thread.id });
    } else {
      route.openThread(entry.environmentId, entry.thread.id);
    }
    layout.closeDrawer();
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
    if (list) reveal(list, id);
  }

  // invariant-ignore: no-unreasoned-effect -- registers standalone thread-list region with global nav store
  $effect(() => {
    if (!layout.sidebarVisible) return;
    return nav.register("sidebar", {
      ids: () => ids,
      reveal: (id) => {
        if (list) reveal(list, id);
      },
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
    });
  });

  // invariant-ignore: no-unreasoned-effect -- registers global thread-stepping shortcuts with nav store
  $effect(() => nav.registerGlobal("threadNext", (count) => step(count)));
  // invariant-ignore: no-unreasoned-effect -- registers global thread-stepping shortcuts with nav store
  $effect(() => nav.registerGlobal("threadPrevious", (count) => step(-count)));

  // Auto-expand a project's Archived section if an archived thread is opened directly.
  watch(
    () => (opened === null ? null : (navIndex.archiveKeyByThread.get(opened) ?? null)),
    (archiveKey) => {
      if (archiveKey && !expandedArchives.has(archiveKey)) expandedArchives.add(archiveKey);
    },
  );

  // Close transient menu or inline rename if its target thread disappears or sidebar hides.
  watch(
    () => ({ visible: layout.sidebarVisible, threads: navIndex.threadsByKey }),
    ({ visible, threads }) => {
      if (!visible) {
        contextMenu = null;
        renamingKey = null;
        return;
      }
      if (contextMenu && !threads.has(contextMenu.entry.key)) contextMenu = null;
      if (renamingKey && !threads.has(renamingKey)) renamingKey = null;
    },
  );

  // The cursor starts on the open thread and moves to each thread that opens, once it is listed.
  let placedFor: string | null = null;
  watch(
    () => ({ visible: layout.sidebarVisible, opened, listed: opened !== null && ids.includes(opened) }),
    ({ visible, opened: target, listed }) => {
      if (!visible || target === null || target === placedFor || !listed) return;
      placedFor = target;
      nav.place("sidebar", target);
    },
  );
</script>

<SidebarShell
  {hasOutliner}
  {hasCanvas}
  {stageActive}
  {activeSurface}
  {active}
  {navExtra}
  onPointerDown={() => {
    nav.focus("sidebar");
    nav.focusRoot();
  }}
  {onOpenSettings}
  {onExit}
>
  <div class="min-h-0 flex-1 overflow-y-auto pb-3" bind:this={list}>
    {#each sections as section (section.machine.id)}
      <div data-machine={section.machine.id}>
        {#if several}
          {@const note = machineNote(section.machine)}
          {@const meta = section.phase === "connected" ? note : section.phase}
          {@const machineSettingsActive =
            route.current.view === "providers" && route.current.environmentId === section.machine.id}
          <div
            class="group mt-2 flex w-full items-center gap-1 border-y bg-sidebar-accent/40 pr-1.5 pl-3 text-2xs font-semibold"
          >
            <Tooltip
              label={[section.machine.label, note, section.phase].filter(Boolean).join(", ")}
              side="bottom"
              align="start"
              class="flex min-w-0 flex-1 py-1"
            >
              <h2 class="flex min-w-0 flex-1 items-center gap-1.5">
                <span
                  class={cn(
                    "size-1.5 shrink-0",
                    section.phase === "connected"
                      ? "bg-success"
                      : "animate-pulse bg-warning motion-reduce:animate-none",
                  )}
                ></span>
                <span class="truncate">{section.machine.label}</span>
                {#if meta}
                  <span class="ml-auto shrink-0 truncate font-normal text-muted-foreground">{meta}</span>
                {/if}
              </h2>
            </Tooltip>
            {#if onOpenSettings}
              <Button
                variant={machineSettingsActive ? "secondary" : "ghost"}
                size="icon-xs"
                tabindex={-1}
                aria-label={plain(copy("agents.settings.machine_configure", { machine: section.machine.label }))}
                class={cn(
                  "shrink-0 transition-opacity",
                  machineSettingsActive ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                )}
                onclick={(event: MouseEvent) => {
                  event.stopPropagation();
                  onOpenSettings(section.machine.id);
                }}
              >
                <Icon name="settings" class="size-3" />
              </Button>
            {/if}
          </div>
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
  {#snippet overlay()}
    {#if contextMenu}
      <ThreadContextMenu
        entry={contextMenu.entry}
        x={contextMenu.x}
        y={contextMenu.y}
        onSelect={handleMenuAction}
        onClose={() => (contextMenu = null)}
      />
    {/if}
  {/snippet}
</SidebarShell>

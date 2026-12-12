<script lang="ts">
  import { Button, Icon, Kbd, Tooltip, cn, watch, type IconName } from "@context/ui";
  import type { Snippet } from "svelte";
  import { SvelteSet } from "svelte/reactivity";

  import type { Action } from "../keys/keymap";
  import { nav } from "../keys/nav.svelte";
  import { reveal } from "../keys/reveal";
  import { copy, plain } from "../lib/copy";
  import { machineNote } from "../lib/formItems";
  import { issuesStore } from "../lib/issues.svelte";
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
  import HeaderNavControls from "./HeaderNavControls.svelte";
  import SidebarProject from "./SidebarProject.svelte";
  import Text from "./Text.svelte";
  import ThreadContextMenu from "./ThreadContextMenu.svelte";

  /** This app's own machine, where an old link without a machine points. */
  const {
    localId,
    hasOutliner = false,
    hasCanvas = false,
    stageActive = false,
    activeSurface = null,
    navExtra,
    body,
    onFocusBody,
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
    body?: Snippet | undefined;
    onFocusBody?: (() => void) | undefined;
    onOpenSurface?: ((intent: AgentSurfaceIntent) => void) | undefined;
    onOpenSettings?: ((environmentId?: EnvironmentId) => void) | undefined;
    onExit?: (() => void) | undefined;
  } = $props();

  const settingsShortcut = $derived(
    typeof navigator !== "undefined" && navigator.userAgent.includes("Mac") ? "⌘," : "Ctrl+,",
  );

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

  const outlinerActive = $derived(stageActive ? activeSurface?.kind === "outliner" : route.current.view === "outliner");
  const canvasActive = $derived(stageActive ? activeSurface?.kind === "canvas" : route.current.view === "canvas");

  interface NavItem {
    readonly action: Action;
    readonly dataAction: string;
    readonly icon: IconName;
    readonly copyKey: string;
    readonly kbd: string;
    readonly active: boolean;
    readonly outline?: boolean;
    readonly showCounts?: boolean;
  }

  const navItems = $derived<readonly NavItem[]>([
    {
      action: "newThread",
      dataAction: "new-thread",
      icon: "plus",
      copyKey: "agents.sidebar.new_thread",
      kbd: "gn",
      active: route.current.view === "new",
      outline: true,
    },
    {
      action: "goIssues",
      dataAction: "go-issues",
      icon: "list-checks",
      copyKey: "agents.region.issues",
      kbd: "gi",
      active: route.current.view === "issues",
      showCounts: true,
    },
    ...(hasOutliner
      ? [
          {
            action: "goOutliner" as const,
            dataAction: "go-outliner",
            icon: "list-tree" as const,
            copyKey: "agents.region.outliner",
            kbd: "go",
            active: outlinerActive,
          },
        ]
      : []),
    ...(hasCanvas
      ? [
          {
            action: "goCanvas" as const,
            dataAction: "go-canvas",
            icon: "pen" as const,
            copyKey: "agents.region.canvas",
            kbd: "gc",
            active: canvasActive,
          },
        ]
      : []),
  ]);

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

  $effect(() => {
    if (!layout.sidebarVisible) return;
    if (body) {
      return nav.register("sidebar", { ids: () => [], onActivate: () => onFocusBody?.() });
    }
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
  $effect(() => nav.registerGlobal("threadNext", (count) => step(count)));
  $effect(() => nav.registerGlobal("threadPrevious", (count) => step(-count)));

  // Auto-expand a project's Archived section if an archived thread is opened directly.
  $effect(() => {
    if (body || opened === null) return;
    const archiveKey = navIndex.archiveKeyByThread.get(opened);
    if (archiveKey && !expandedArchives.has(archiveKey)) expandedArchives.add(archiveKey);
  });

  // Close transient menu or inline rename if its target thread disappears or sidebar hides.
  watch(
    () => (body ? null : { visible: layout.sidebarVisible, threads: navIndex.threadsByKey }),
    (next) => {
      if (!next) return;
      if (!next.visible) {
        contextMenu = null;
        renamingKey = null;
        return;
      }
      if (contextMenu && !next.threads.has(contextMenu.entry.key)) contextMenu = null;
      if (renamingKey && !next.threads.has(renamingKey)) renamingKey = null;
    },
  );

  // The cursor starts on the open thread and moves to each thread that opens, once it is listed.
  let placedFor: string | null = null;
  $effect(() => {
    if (body || !layout.sidebarVisible || opened === null || opened === placedFor || !ids.includes(opened)) return;
    placedFor = opened;
    nav.place("sidebar", opened);
  });
</script>

{#if layout.sidebarVisible}
  {#if layout.sidebarOverlay}
    <button
      type="button"
      tabindex={-1}
      aria-label={plain(copy("agents.sidebar.close_label"))}
      data-sidebar-backdrop
      class="absolute inset-0 z-40 bg-background/60 backdrop-blur-[1px]"
      onclick={() => layout.closeDrawer()}
    ></button>
  {/if}
  <nav
    class={cn(
      "flex min-h-0 flex-col border-r bg-sidebar text-sidebar-foreground select-none",
      layout.sidebarOverlay && "absolute inset-y-0 left-0 z-40 w-[min(17rem,85vw)] shadow-xl",
    )}
    data-sidebar
    data-sidebar-overlay={layout.sidebarOverlay ? "" : undefined}
    data-active={active || undefined}
    onpointerdown={() => {
      if (body) return;
      nav.focus("sidebar");
      nav.focusRoot();
    }}
  >
    <header class="drag-region topbar-leading-inset flex h-(--topbar-height) shrink-0 items-center border-b pr-2">
      <HeaderNavControls {onExit} />
    </header>
    <div class="flex flex-col gap-1.5 p-2">
      {#each navItems as item (item.dataAction)}
        <Button
          variant={item.active ? "secondary" : item.outline ? "outline" : "ghost"}
          size="sm"
          class="w-full justify-between"
          tabindex={-1}
          aria-current={item.active ? "page" : undefined}
          data-action={item.dataAction}
          onclick={() => nav.run(item.action, 1)}
        >
          <span class="flex items-center gap-1.5">
            <Icon name={item.icon} />
            <span><Text text={copy(item.copyKey)} /></span>
            {#if item.showCounts}
              {#if issuesStore.verify.length > 0}
                <span class="rounded bg-warning/15 px-1 font-mono text-3xs text-warning">
                  {issuesStore.verify.length}v
                </span>
              {/if}
              {#if issuesStore.ready.length > 0}
                <span class="font-mono text-3xs text-muted-foreground">{issuesStore.ready.length}</span>
              {/if}
            {/if}
          </span>
          <Kbd>{item.kbd}</Kbd>
        </Button>
      {/each}
      {@render navExtra?.()}
    </div>
    {#if body}
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden" bind:this={list}>
        {@render body()}
      </div>
    {:else}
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
    {/if}
    {#if onOpenSettings}
      <div class="shrink-0 border-t border-sidebar-border px-2 py-1.5">
        <Button
          variant={route.current.view === "providers" ? "secondary" : "ghost"}
          size="sm"
          class={cn("w-full justify-between", route.current.view !== "providers" && "text-muted-foreground")}
          tabindex={-1}
          aria-current={route.current.view === "providers" ? "page" : undefined}
          data-action="open-settings"
          onclick={() => onOpenSettings()}
        >
          <span class="flex items-center gap-1.5">
            <Icon name="settings" class="size-3.5" />
            <span><Text text={copy("agents.settings.title")} /></span>
          </span>
          <Kbd>{settingsShortcut}</Kbd>
        </Button>
      </div>
    {/if}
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
{/if}

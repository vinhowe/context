<script lang="ts">
  import { sidebar } from "$lib/ipc";
  // Headless coordinator for hold-tap-release vertical MRU switchers projected onto Layer 2 (#overlay):
  // - Ctrl+Tab across Tasks (`onTaskCycle` from hardware CONTROL_FLAG poll)
  // - Option+Tab within Active Workspace (`onCycle` from hardware OPTION_FLAG poll)
  import { onMount } from "svelte";
  import { mruStore } from "@context/agents";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import type { ContextOverlaySurface, MruTaskOverlayRow, MruWorkspaceOverlayRow } from "$shared/context-overlay";
  import { useContextOverlayClient } from "../overlay/client";
  import { resolveDisplayTitle } from "./titles";
  import { isTaskPrivate, taskDisplayLabel, type TimelineTask } from "./types";
  import { outlinerWorkspaceKey, type WorkspaceItem } from "./workspace";
  import { useWorkspaceController } from "./workspace-controller.svelte";

  const ctrl = useWorkspaceController();
  const overlayClient = useContextOverlayClient();
  const mru = ctrl.mru;

  const liveTabsByUid = $derived(new Map(ctrl.browserStore.snapshot.tabs.map((t) => [t.uid, t])));
  const liveTitlesByKey = $derived(ctrl.liveTitlesByKey);

  function previewTabs(task: TimelineTask): BrowserTabSummary[] {
    return task.tabUids.map((uid) => liveTabsByUid.get(uid)).filter((t): t is BrowserTabSummary => t !== undefined);
  }

  function runAtomicCommit(fn: () => void): void {
    if (overlayClient) overlayClient.commitAndHide("mru", fn);
    else fn();
  }

  function commitTaskAtomically(task: TimelineTask): void {
    runAtomicCommit(() => ctrl.switchTaskAndRestore(task.id));
  }

  function commitWorkspaceAtomically(item: WorkspaceItem, split = false): void {
    runAtomicCommit(() => ctrl.selectWorkspaceItem(item, split));
  }

  const mruOverlaySurface = $derived.by<Exclude<ContextOverlaySurface, { readonly kind: "none" }> | null>(() => {
    if (mru.taskOpen) {
      const activeId = ctrl.timeline.state.activeTaskId;
      const tasks: MruTaskOverlayRow[] = mru.taskList.map((task) => {
        const tabs = previewTabs(task);
        const isCurrent = task.id === activeId;
        const isPrivate = isTaskPrivate(task);
        const hiddenPrivate = isPrivate && !isCurrent;
        const firstNote = task.outlinerThreads[0];
        return {
          id: task.id,
          displayName: taskDisplayLabel(task, isCurrent),
          color: task.color,
          isCurrent,
          isPrivate,
          hiddenPrivate,
          tabPreviewText: tabs
            .slice(0, 2)
            .map((t) => t.title || t.url)
            .join(", "),
          tabCount: tabs.length,
          firstNoteTitle: firstNote
            ? resolveDisplayTitle(
                liveTitlesByKey.get(outlinerWorkspaceKey(firstNote.threadId)),
                firstNote.title,
                "Note",
              )
            : null,
          agentCount: task.agentThreads.length,
          canvasCount: task.canvasBoards.length,
          terminalCount: (task.terminals ?? []).length,
        };
      });
      return { kind: "mru-tasks", selectedIndex: mru.taskIndex, tasks };
    }
    if (mru.workspaceOpen) {
      const task = mru.workspaceTask;
      const focusedKey = ctrl.focusedSurfaceKey;
      const items: MruWorkspaceOverlayRow[] = mru.workspaceItems.map((item) => ({
        key: item.key,
        kind: item.kind,
        title: item.title,
        subtitle: item.subtitle,
        ...(item.kind === "tab" || item.kind === "closed-tab" ? { favicon: item.favicon } : {}),
        isCurrent: item.key === focusedKey,
        isClosed: item.kind === "closed-tab",
      }));
      return {
        kind: "mru-workspace",
        taskName: task?.name ?? null,
        taskColor: task?.color ?? null,
        selectedIndex: mru.workspaceIndex,
        items,
      };
    }
    return null;
  });

  // invariant-ignore: no-unreasoned-effect -- projects active MRU switcher state to the Layer 2 overlay WebContentsView
  $effect(() => {
    if (!overlayClient) return;
    if (mruOverlaySurface) {
      overlayClient.setSlot("mru", { focus: true, bounds: { kind: "full" }, surface: mruOverlaySurface });
    } else {
      overlayClient.setSlot("mru", null);
    }
  });

  function onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || document.querySelector("[data-dev-shield]") !== null) return;
    if (mru.open && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "t") {
      sidebar.contextCycleEnd();
      mru.closeWorkspace();
      mru.closeTasks();
      return;
    }
    if (
      mru.handleKeyDown(
        event,
        (task) => {
          sidebar.contextCycleEnd();
          commitTaskAtomically(task);
        },
        (item, split) => {
          sidebar.contextCycleEnd();
          commitWorkspaceAtomically(item, split);
        },
      )
    ) {
      if (!mru.open) sidebar.contextCycleEnd();
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  onMount(() => {
    const stopCycle = sidebar.onCycle((phase) => {
      if (phase.phase === "start") mruStore.close();
      ctrl.handleOptionCycle(phase, commitWorkspaceAtomically);
    });
    const stopTaskCycle = sidebar.onTaskCycle((phase) => {
      if (phase.phase === "start") mruStore.close();
      ctrl.handleControlCycle(phase, commitTaskAtomically);
    });
    const stopTaskEvents = overlayClient?.onEvent("mru-tasks", (event) => {
      if (event.type === "hover") {
        mru.hoverTask(event.index);
      } else if (event.type === "step") {
        mru.stepTaskIndex(event.delta);
      } else if (event.type === "commit") {
        sidebar.contextCycleEnd();
        const explicit = event.index !== undefined ? mru.taskList[event.index] : undefined;
        mru.commitTask(commitTaskAtomically, explicit);
      } else {
        sidebar.contextCycleEnd();
        mru.closeTasks();
      }
    });
    const stopWorkspaceEvents = overlayClient?.onEvent("mru-workspace", (event) => {
      if (event.type === "hover") {
        mru.hoverWorkspace(event.index);
      } else if (event.type === "step") {
        mru.stepWorkspaceIndex(event.delta);
      } else if (event.type === "commit") {
        sidebar.contextCycleEnd();
        const explicit = event.index !== undefined ? mru.workspaceItems[event.index] : undefined;
        mru.commitWorkspace(commitWorkspaceAtomically, explicit, event.split);
      } else {
        sidebar.contextCycleEnd();
        mru.closeWorkspace();
      }
    });
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      stopCycle();
      stopTaskCycle();
      stopTaskEvents?.();
      stopWorkspaceEvents?.();
      overlayClient?.setSlot("mru", null);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  });
</script>

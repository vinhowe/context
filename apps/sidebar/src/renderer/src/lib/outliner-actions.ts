// Contextual Outliner actions shared by the standalone Command Palette (⌘T / ⌘K) and
// Context's unified Cmd+T Command Bar (outliner-palette-provider.ts).
import { sidebar } from "$lib/ipc";
import type { IconName } from "@context/ui";
import { titleOf, type Entry } from "$shared/model";
import { startFilter } from "./filters.svelte";
import { togglePlain } from "./mdmode.svelte";
import { byTimeCommand } from "./outline-commands";
import { glance } from "./panes.svelte";
import { openIn, openMerge, openRename, openSwitcher } from "./pickers";
import { popOut } from "./popout";
import { store } from "./store.svelte";
import { canModifyThread, deleteThreadEntry, letGoThread, toggleFinishThread, togglePrivateThread } from "./thread-ops";
import { setLayout, toggleHelp, ui } from "./ui.svelte";
import { used } from "./usage";
import { leave, toggleLog, togglePins, toggleThreads, toggleThreadSort, view } from "./view.svelte";

export interface OutlinerAction {
  readonly id: string;
  readonly title: string;
  readonly category: "Thread" | "Navigate" | "Outliner" | "Window";
  readonly icon: IconName;
  readonly shortcut?: string;
  readonly keywords: string;
  readonly danger?: boolean;
  /** Keep the newly opened overlay instead of closing the palette back to root. */
  readonly opensOverlay?: boolean;
  readonly run: () => void | Promise<void>;
}

function threadStructureActions(thread: Entry, title: string): OutlinerAction[] {
  const out: OutlinerAction[] = [];
  if (canModifyThread(thread)) {
    out.push(
      {
        id: "thread.rename",
        title: `Rename “${title}”…`,
        category: "Thread",
        icon: "pencil",
        keywords: `rename title edit name ${title}`,
        opensOverlay: true,
        run: () => openRename(thread),
      },
      {
        id: "thread.merge",
        title: `Merge “${title}” into…`,
        category: "Thread",
        icon: "git-branch",
        keywords: `merge combine duplicate consolidate ${title}`,
        opensOverlay: true,
        run: () => openMerge(thread),
      },
    );
  }
  out.push(
    {
      id: "thread.in",
      title: `File “${title}” in…`,
      category: "Thread",
      icon: "folder-plus",
      shortcut: "F",
      keywords: `file parent area put in ${title}`,
      opensOverlay: true,
      run: openIn,
    },
    {
      id: "thread.new-inside",
      title: `New sub-thread in “${title}”…`,
      category: "Thread",
      icon: "plus",
      shortcut: "N",
      keywords: `sub child nested thread new ${title}`,
      opensOverlay: true,
      run: () => openSwitcher({ purpose: "child" }),
    },
  );
  return out;
}

function threadLifecycleActions(thread: Entry, title: string): OutlinerAction[] {
  const out: OutlinerAction[] = [];
  const resolved = thread.state === "resolved";
  const isPrivate = store.model.privacy.has(thread.id);
  if (!store.model.buffers.has(thread.id)) {
    out.push({
      id: "thread.finish",
      title: resolved ? `Reopen “${title}”` : `Finish “${title}”`,
      category: "Thread",
      icon: "check",
      keywords: `finish done resolve reopen open ${title}`,
      run: async () => {
        used(resolved ? "thread.open" : "thread.finish", "palette");
        await toggleFinishThread(thread);
      },
    });
    if (!resolved) {
      out.push({
        id: "thread.let-go",
        title: `Let go of “${title}”`,
        category: "Thread",
        icon: "archive",
        keywords: `letgo drop archive close ${title}`,
        run: async () => {
          used("thread.let-go", "palette");
          await letGoThread(thread);
        },
      });
    }
    out.push({
      id: "thread.private",
      title: isPrivate ? `Remove private from “${title}”` : `Make “${title}” private`,
      category: "Thread",
      icon: "eye-off",
      keywords: `private secret hide screenshot ${title}`,
      run: async () => {
        used("thread.private", "palette");
        await togglePrivateThread(thread);
      },
    });
  }
  return out;
}

function threadExtraActions(thread: Entry, title: string): OutlinerAction[] {
  const out: OutlinerAction[] = [];
  if (store.model.orders.of(thread.id)) {
    out.push({
      id: "thread.bytime",
      title: "Sort by time",
      category: "Thread",
      icon: "clock",
      keywords: "bytime order chronological reset sort",
      run: async () => {
        used("thread.bytime", "palette");
        await byTimeCommand();
      },
    });
  }
  out.push({
    id: "thread.notes",
    title: "Open notes in window",
    category: "Thread",
    icon: "maximize",
    keywords: "notes writing window popout",
    run: () => {
      used("thread.notes", "palette");
      sidebar.openWriting(thread.id);
    },
  });
  if (canModifyThread(thread)) {
    out.push({
      id: "thread.delete",
      title: `Delete “${title}”`,
      category: "Thread",
      icon: "trash",
      danger: true,
      keywords: `delete remove trash duplicate ${title}`,
      run: async () => {
        used("thread.delete", "palette");
        await deleteThreadEntry(thread);
      },
    });
  }
  return out;
}

function currentThreadActions(thread: Entry): OutlinerAction[] {
  const title = titleOf(thread);
  return [
    ...threadStructureActions(thread, title),
    ...threadLifecycleActions(thread, title),
    ...threadExtraActions(thread, title),
  ];
}

function navItem(
  id: string,
  title: string,
  icon: IconName,
  opts: { shortcut: string; keywords: string; opensOverlay?: boolean; run: () => void },
): OutlinerAction {
  return { id, title, category: "Navigate", icon, ...opts };
}

function threadSortAction(): OutlinerAction {
  const title = !view.threadsView
    ? "Largest threads"
    : view.threadSort === "largest"
      ? "Sort threads by activity"
      : "Sort threads by most entries";
  return navItem("threads.sort", title, "arrow-up-down", {
    shortcut: "gs",
    keywords: "largest biggest popular count entries size sort threads",
    run: () => {
      used("threads.sort", "palette");
      toggleThreadSort();
    },
  });
}

function navigationActions(): OutlinerAction[] {
  const out: OutlinerAction[] = [
    navItem("finder.go", "Go to thread…", "search", {
      shortcut: "Space",
      keywords: "find switch thread jump open",
      opensOverlay: true,
      run: () => openSwitcher({ purpose: "go" }),
    }),
    navItem("threads.view", "Threads", "layers", {
      shortcut: "gt",
      keywords: "threads all areas unfiled no thread",
      run: () => {
        used("threads.view", "palette");
        toggleThreads();
      },
    }),
    threadSortAction(),
    navItem("pins.view", "Pins", "pin", {
      shortcut: "g'",
      keywords: "pins pinned due",
      run: () => {
        used("pins.view", "palette");
        togglePins();
      },
    }),
    navItem("log.view", "Day's log", "clock", {
      shortcut: "gL",
      keywords: "log journal today timeline",
      run: () => {
        used("log.view", "palette");
        toggleLog();
      },
    }),
    navItem("glance", "Glance wide", "layout-grid", {
      shortcut: "gl",
      keywords: "glance week month plan multi pane",
      run: () => {
        used("glance", "palette");
        glance();
      },
    }),
  ];
  if (view.current || view.over) {
    out.push(
      navItem("nav.today", "Today", "calendar-check", {
        shortcut: "q",
        keywords: "today home leave root",
        run: () => {
          used("nav.today", "palette");
          leave();
        },
      }),
    );
  }
  return out;
}

function outlinerUtilityActions(): OutlinerAction[] {
  return [
    {
      id: "filter.deep",
      title: "Filter entries…",
      category: "Outliner",
      icon: "list-filter",
      shortcut: "/",
      keywords: "filter search find",
      opensOverlay: true,
      run: () => startFilter(true),
    },
    {
      id: "thread.names",
      title: "Review unnamed threads",
      category: "Outliner",
      icon: "pen-line",
      keywords: "names unnamed titles",
      opensOverlay: true,
      run: () => {
        used("thread.names", "palette");
        ui.overlay = { kind: "names" };
      },
    },
    {
      id: "edit.plain",
      title: "Toggle plain Markdown",
      category: "Outliner",
      icon: "code",
      keywords: "plain markdown raw live preview",
      run: () => {
        used("edit.plain", "palette");
        togglePlain();
      },
    },
    {
      id: "help",
      title: "Keyboard shortcuts",
      category: "Outliner",
      icon: "file-text",
      shortcut: "?",
      keywords: "help keys shortcuts",
      opensOverlay: true,
      run: () => {
        used("help", "palette");
        toggleHelp();
      },
    },
  ];
}

function windowActions(): OutlinerAction[] {
  if (ui.inContextWindow) return [];
  const pinned = ui.status?.pinned ?? true;
  const side = ui.status?.side ?? "right";
  const nextSide = side === "left" ? "right" : "left";
  return [
    {
      id: "window.dock",
      title: pinned ? "Float sidebar" : "Dock sidebar",
      category: "Window",
      icon: "panel-left",
      shortcut: "⌥P",
      keywords: "dock float pin window",
      run: () => {
        used("window.dock", "palette");
        void setLayout({ pinned: !pinned });
      },
    },
    {
      id: "window.side",
      title: `Move sidebar to ${nextSide}`,
      category: "Window",
      icon: nextSide === "left" ? "arrow-left" : "arrow-right",
      keywords: `side ${nextSide} move edge`,
      run: () => {
        used("window.side", "palette");
        void setLayout({ side: nextSide });
      },
    },
    {
      id: "pane.popout",
      title: "Pop out pane into window",
      category: "Window",
      icon: "maximize",
      shortcut: "⌃w T",
      keywords: "window popout detach",
      run: () => {
        used("pane.popout", "palette");
        popOut();
      },
    },
  ];
}

/** Build the ordered, context-aware list of Outliner actions valid right now. */
export function getOutlinerActions(): OutlinerAction[] {
  const thread = view.current;
  return [
    ...(thread ? currentThreadActions(thread) : []),
    ...navigationActions(),
    ...outlinerUtilityActions(),
    ...windowActions(),
  ];
}

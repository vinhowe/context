// Application menu for Context:
// 1. Single authoritative owner of window/tab lifecycle accelerators (`Cmd+W` close active tab/pane,
//    `Cmd+Shift+T` reopen closed tab, `Cmd+Shift+W` close window) so `Cmd+W` never binds to macOS's
//    native `role: "close"` (performClose:) and never double-fires.
// 2. Post-page owner of page-overridable browser shortcuts (`Cmd+F`, `Cmd+G`, `Cmd+Shift+G`,
//    `Cmd+E`, `Cmd+P`, `Cmd+Shift+S`, `Cmd+D`): Chromium delivers these to the webpage's `keydown`
//    first and only falls through to the Menu accelerator when the page does not `preventDefault()`,
//    so Google Docs, Sheets, Figma, Monaco, VS Code Web, and DevTools handle them natively.
import { BaseWindow, Menu, type MenuItemConstructorOptions } from "electron";

export interface AppMenuHandlers {
  readonly onCloseActive: () => void;
  readonly onReopenTab: () => void;
  readonly onCloseWindow: () => void;
  readonly onTogglePinTab?: () => void;
  readonly onSavePage?: () => void;
  readonly onPrint?: () => void;
  readonly onFind?: () => void;
  readonly onFindNext?: () => void;
  readonly onFindPrev?: () => void;
  readonly onFindUseSelection?: () => void;
  readonly onOpenTaskManager?: () => void;
  readonly platform?: NodeJS.Platform;
}

/** Build the application menu template with tab lifecycle and post-page browser shortcuts. */
export function buildAppMenuTemplate(handlers: AppMenuHandlers): MenuItemConstructorOptions[] {
  const isMac = (handlers.platform ?? process.platform) === "darwin";
  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    template.push({
      role: "appMenu",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  }

  template.push(
    {
      label: "File",
      submenu: [
        { label: "Close Tab", accelerator: "CmdOrCtrl+W", click: () => handlers.onCloseActive() },
        { label: "Reopen Closed Tab", accelerator: "CmdOrCtrl+Shift+T", click: () => handlers.onReopenTab() },
        { label: "Pin Tab", accelerator: "CmdOrCtrl+D", click: () => handlers.onTogglePinTab?.() },
        { type: "separator" },
        { label: "Save Page As…", accelerator: "CmdOrCtrl+Shift+S", click: () => handlers.onSavePage?.() },
        { label: "Print…", accelerator: "CmdOrCtrl+P", click: () => handlers.onPrint?.() },
        { type: "separator" },
        { label: "Close Window", accelerator: "CmdOrCtrl+Shift+W", click: () => handlers.onCloseWindow() },
        ...(!isMac ? [{ type: "separator" as const }, { role: "quit" as const }] : []),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(isMac ? [{ role: "pasteAndMatchStyle" as const }] : []),
        { role: "delete" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Find",
          submenu: [
            { label: "Find…", accelerator: "CmdOrCtrl+F", click: () => handlers.onFind?.() },
            { label: "Find Next", accelerator: "CmdOrCtrl+G", click: () => handlers.onFindNext?.() },
            { label: "Find Previous", accelerator: "CmdOrCtrl+Shift+G", click: () => handlers.onFindPrev?.() },
            {
              label: "Use Selection for Find",
              accelerator: "CmdOrCtrl+E",
              click: () => handlers.onFindUseSelection?.(),
            },
          ],
        },
      ],
    },
    {
      label: "View",
      submenu: [{ role: "togglefullscreen" }],
    },
    {
      role: "windowMenu",
      submenu: isMac
        ? [
            { role: "minimize" },
            { role: "zoom" },
            ...(handlers.onOpenTaskManager
              ? [{ type: "separator" as const }, { label: "Task Manager", click: () => handlers.onOpenTaskManager?.() }]
              : []),
            { type: "separator" },
            { role: "front" },
          ]
        : [
            { role: "minimize" },
            ...(handlers.onOpenTaskManager
              ? [{ type: "separator" as const }, { label: "Task Manager", click: () => handlers.onOpenTaskManager?.() }]
              : []),
          ],
    },
  );

  return template;
}

function isContextFocused(getContextWindow: () => BaseWindow | null): boolean {
  const focused = BaseWindow.getFocusedWindow();
  const context = getContextWindow();
  return Boolean(context && !context.isDestroyed() && (!focused || focused === context));
}

/** Install the custom application menu as the single owner of tab-lifecycle and post-page browser shortcuts. */
export function installAppMenu(opts: {
  readonly getContextWindow: () => BaseWindow | null;
  readonly onCloseActiveInContext: () => void;
  readonly onReopenTabInContext: () => void;
  readonly onTogglePinTabInContext?: () => void;
  readonly onSavePageInContext?: () => void;
  readonly onPrintInContext?: () => void;
  readonly onFindInContext?: () => void;
  readonly onFindNextInContext?: () => void;
  readonly onFindPrevInContext?: () => void;
  readonly onFindUseSelectionInContext?: () => void;
  readonly onOpenTaskManager?: () => void;
}): void {
  const whenContext = (fn?: () => void) => () => {
    if (isContextFocused(opts.getContextWindow)) fn?.();
  };
  const menu = Menu.buildFromTemplate(
    buildAppMenuTemplate({
      onCloseActive: whenContext(opts.onCloseActiveInContext),
      onReopenTab: whenContext(opts.onReopenTabInContext),
      onCloseWindow: () => {
        const focused = BaseWindow.getFocusedWindow();
        if (focused && !focused.isDestroyed()) focused.close();
      },
      onTogglePinTab: whenContext(opts.onTogglePinTabInContext),
      onSavePage: whenContext(opts.onSavePageInContext),
      onPrint: whenContext(opts.onPrintInContext),
      onFind: whenContext(opts.onFindInContext),
      onFindNext: whenContext(opts.onFindNextInContext),
      onFindPrev: whenContext(opts.onFindPrevInContext),
      onFindUseSelection: whenContext(opts.onFindUseSelectionInContext),
      ...(opts.onOpenTaskManager ? { onOpenTaskManager: opts.onOpenTaskManager } : {}),
    }),
  );
  Menu.setApplicationMenu(menu);
}

// Application menu for Context: single authoritative owner of window/tab lifecycle accelerators
// (`Cmd+W` close active tab/pane, `Cmd+Shift+T` reopen closed tab, `Cmd+Shift+W` close window) so
// `Cmd+W` never binds to macOS's native `role: "close"` (performClose:) and never double-fires
// across before-input-event / renderer keydown / NSMenu.
import { BaseWindow, Menu, type MenuItemConstructorOptions } from "electron";

export interface AppMenuHandlers {
  readonly onCloseActive: () => void;
  readonly onReopenTab: () => void;
  readonly onCloseWindow: () => void;
  readonly onOpenTaskManager?: () => void;
  readonly platform?: NodeJS.Platform;
}

/** Build the application menu template: Cmd+W closes active tab/pane; Cmd+Shift+T reopens; Cmd+Shift+W closes window. */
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

/** Install the custom application menu as the single owner of Cmd+W, Cmd+Shift+T, and Cmd+Shift+W. */
export function installAppMenu(opts: {
  readonly getContextWindow: () => BaseWindow | null;
  readonly onCloseActiveInContext: () => void;
  readonly onReopenTabInContext: () => void;
  readonly onOpenTaskManager?: () => void;
}): void {
  const menu = Menu.buildFromTemplate(
    buildAppMenuTemplate({
      onCloseActive: () => {
        if (isContextFocused(opts.getContextWindow)) opts.onCloseActiveInContext();
      },
      onReopenTab: () => {
        if (isContextFocused(opts.getContextWindow)) opts.onReopenTabInContext();
      },
      onCloseWindow: () => {
        const focused = BaseWindow.getFocusedWindow();
        if (focused && !focused.isDestroyed()) focused.close();
      },
      ...(opts.onOpenTaskManager ? { onOpenTaskManager: opts.onOpenTaskManager } : {}),
    }),
  );
  Menu.setApplicationMenu(menu);
}

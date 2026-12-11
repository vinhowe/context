// Application menu for Context: replaces Electron's default menu so Cmd+W never binds to
// macOS's native `role: "close"` (performClose:), which would close the whole window whenever
// focus isn't inside a WebContents whose before-input-event intercepts it (e.g. booting tabs).
import { BaseWindow, Menu, type MenuItemConstructorOptions } from "electron";

export interface AppMenuHandlers {
  readonly onCloseActive: () => void;
  readonly onCloseWindow: () => void;
  readonly platform?: NodeJS.Platform;
}

/** Build the application menu template: Cmd+W closes active tab/pane only; Cmd+Shift+W closes the window. */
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
        ? [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }]
        : [{ role: "minimize" }],
    },
  );

  return template;
}

/** Install the custom application menu so Cmd+W can never close a window via native NSMenu. */
export function installAppMenu(opts: {
  readonly getContextWindow: () => BaseWindow | null;
  readonly onCloseActiveInContext: () => void;
}): void {
  const menu = Menu.buildFromTemplate(
    buildAppMenuTemplate({
      onCloseActive: () => {
        const focused = BaseWindow.getFocusedWindow();
        const context = opts.getContextWindow();
        if (context && !context.isDestroyed() && (!focused || focused === context)) {
          opts.onCloseActiveInContext();
        }
      },
      onCloseWindow: () => {
        const focused = BaseWindow.getFocusedWindow();
        if (focused && !focused.isDestroyed()) focused.close();
      },
    }),
  );
  Menu.setApplicationMenu(menu);
}

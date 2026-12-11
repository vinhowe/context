import { app, dialog, shell, type BaseWindow, type WebContents } from "electron";
import type { BrowserOverlayHost } from "./overlay.js";
import type { BrowserPermissionStore } from "./permissions.js";

export async function confirmExternalOpen(parent: BaseWindow | null, raw: string): Promise<void> {
  let scheme: string;
  try {
    scheme = new URL(raw).protocol;
  } catch {
    return;
  }
  const opts: Electron.MessageBoxOptions = {
    type: "question",
    buttons: ["Cancel", `Open ${scheme} app`],
    defaultId: 1,
    cancelId: 0,
    message: "Open external application?",
    detail: raw,
  };
  const { response } =
    parent && !parent.isDestroyed() ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
  if (response === 1) await shell.openExternal(raw);
}

export interface BlockingUnloadTab {
  readonly uid: string;
  readonly title: string;
}

/** Warn before quitting or restarting when one or more live browser tabs report unsaved changes via `beforeunload`. */
export async function confirmBeforeUnloadTabs(
  parent: BaseWindow | null,
  blocking: readonly BlockingUnloadTab[],
  action: "quit" | "restart",
): Promise<boolean> {
  if (blocking.length === 0) return true;
  const shown = blocking.slice(0, 5).map((t) => `- ${t.title || "Untitled tab"}`);
  if (blocking.length > 5) shown.push(`and ${blocking.length - 5} more`);
  const verb = action === "restart" ? "Restart" : "Quit";
  const opts: Electron.MessageBoxOptions = {
    type: "warning",
    buttons: ["Stay", `${verb} anyway`],
    defaultId: 0,
    cancelId: 0,
    title: `${verb} Context?`,
    message:
      blocking.length === 1
        ? "A browser tab has unsaved changes."
        : `${blocking.length} browser tabs have unsaved changes.`,
    detail: shown.join("\n"),
  };
  const { response } =
    parent && !parent.isDestroyed() ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
  return response === 1;
}

export function wireBeforeUnload(getParent: () => BaseWindow | null, wc: WebContents): void {
  wc.on("will-prevent-unload", (event) => {
    const parent = getParent();
    const opts: Electron.MessageBoxSyncOptions = {
      type: "question",
      buttons: ["Stay", "Leave"],
      defaultId: 0,
      cancelId: 0,
      title: "Leave site?",
      message: "Changes you made may not be saved.",
    };
    const choice =
      parent && !parent.isDestroyed() ? dialog.showMessageBoxSync(parent, opts) : dialog.showMessageBoxSync(opts);
    if (choice === 1) event.preventDefault();
  });
}

export interface BrowserDialogDeps {
  readonly getParent: () => BaseWindow | null;
  readonly ownsWebContents: (wc: WebContents) => boolean;
  readonly overlays: BrowserOverlayHost;
  readonly permissions: BrowserPermissionStore;
  readonly onCertOverrideChanged: () => void;
}

function promptCertificateOverride(
  deps: BrowserDialogDeps,
  host: string,
  error: string,
  callback: (isTrusted: boolean) => void,
): void {
  const parent = deps.getParent();
  const opts: Electron.MessageBoxOptions = {
    type: "warning",
    buttons: ["Block (Safe)", `Proceed to ${host} anyway`],
    defaultId: 0,
    cancelId: 0,
    title: "Untrusted Certificate",
    message: `Certificate error (${error}) on ${host}`,
    detail: "Only proceed if this is a local dev server or an intentional test site.",
  };
  const ask = parent && !parent.isDestroyed() ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts);
  void ask.then(({ response }) => {
    if (response === 1) {
      deps.permissions.allowCertHost(host);
      deps.onCertOverrideChanged();
    }
    callback(response === 1);
  });
}

type LoginArgs = [
  event: Electron.Event,
  wc: WebContents | null,
  details: Electron.AuthenticationResponseDetails,
  authInfo: Electron.AuthInfo,
  callback: (username?: string, password?: string) => void,
];

type CertArgs = [
  event: Electron.Event,
  wc: WebContents,
  url: string,
  error: string,
  cert: Electron.Certificate,
  callback: (isTrusted: boolean) => void,
];

export function installBrowserDialogs(deps: BrowserDialogDeps): () => void {
  const onLogin = (...args: LoginArgs) => {
    const [event, wc, , authInfo, callback] = args;
    if (!wc || !deps.ownsWebContents(wc)) return;
    event.preventDefault();
    void deps.overlays.requestBasicAuth(authInfo.host, authInfo.realm).then((creds) => {
      if (creds) callback(creds.username, creds.password);
      else callback();
    });
  };

  const onCertError = (...args: CertArgs) => {
    const [event, wc, rawUrl, error, , callback] = args;
    if (!deps.ownsWebContents(wc)) return;
    event.preventDefault();
    let host: string;
    try {
      host = new URL(rawUrl).host;
    } catch {
      callback(false);
      return;
    }
    if (deps.permissions.hasCertOverride(host)) {
      callback(true);
      return;
    }
    promptCertificateOverride(deps, host, error, callback);
  };

  app.on("login", onLogin);
  app.on("certificate-error", onCertError);
  return () => {
    app.removeListener("login", onLogin);
    app.removeListener("certificate-error", onCertError);
  };
}

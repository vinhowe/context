import { app, BrowserWindow, dialog, shell, type AuthInfo, type WebContents } from "electron";

const EXTERNAL_SCHEMES = new Set(["mailto:", "tel:", "slack:", "vscode:", "zoommtg:", "facetime:", "maps:"]);
const allowedCertHosts = new Set<string>();

export function isExternalUrl(raw: string): boolean {
  try {
    return EXTERNAL_SCHEMES.has(new URL(raw).protocol);
  } catch {
    return false;
  }
}

export async function confirmExternalOpen(parent: BrowserWindow | null, raw: string): Promise<void> {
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

export function wireBeforeUnload(getParent: () => BrowserWindow | null, wc: WebContents): void {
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

function authPromptHtml(host: string, realm: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:#171717;color:#e5e5e5;font:12px -apple-system,sans-serif;padding:16px}
    h3{font-size:14px;margin-bottom:4px} p{color:#a3a3a3;margin-bottom:12px}
    label{display:block;margin-bottom:8px}
    input{width:100%;margin-top:4px;padding:6px 8px;border-radius:6px;border:1px solid #383838;background:#242424;color:#fff}
    .bar{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
    button{padding:6px 12px;border-radius:6px;border:1px solid #444;background:#262626;color:#fff;cursor:pointer}
    button.primary{background:#e5e5e5;color:#141414;border-color:#e5e5e5;font-weight:600}
  </style></head><body>
    <h3>Sign in to ${esc(host)}</h3>
    <p>${esc(realm || "HTTP Basic Authentication")}</p>
    <form id="f">
      <label>Username<input id="u" autocomplete="username" autofocus /></label>
      <label>Password<input id="p" type="password" autocomplete="current-password" /></label>
      <div class="bar">
        <button type="button" id="c">Cancel</button>
        <button type="submit" class="primary">Sign in</button>
      </div>
    </form>
    <script>
      document.getElementById("f").onsubmit = (e) => {
        e.preventDefault();
        document.title = "AUTH:" + JSON.stringify({ u: document.getElementById("u").value, p: document.getElementById("p").value });
      };
      document.getElementById("c").onclick = () => { document.title = "AUTH:CANCEL"; };
    </script></body></html>`;
}

function promptBasicAuth(parent: BrowserWindow | null, authInfo: AuthInfo): Promise<{ u: string; p: string } | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (creds: { u: string; p: string } | null) => {
      if (done) return;
      done = true;
      if (!modal.isDestroyed()) modal.close();
      resolve(creds);
    };
    const modal = new BrowserWindow({
      ...(parent && !parent.isDestroyed() ? { parent, modal: true } : {}),
      width: 380,
      height: 230,
      resizable: false,
      title: "Authentication Required",
      backgroundColor: "#171717",
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    modal.on("closed", () => finish(null));
    modal.webContents.on("page-title-updated", (e, title) => {
      if (!title.startsWith("AUTH:")) return;
      e.preventDefault();
      const body = title.slice(5);
      if (body === "CANCEL") {
        finish(null);
        return;
      }
      try {
        const parsed = JSON.parse(body) as { u?: unknown; p?: unknown };
        finish({ u: typeof parsed.u === "string" ? parsed.u : "", p: typeof parsed.p === "string" ? parsed.p : "" });
      } catch {
        finish(null);
      }
    });
    void modal.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(authPromptHtml(authInfo.host, authInfo.realm))}`,
    );
  });
}

export function installBrowserDialogs(
  getParent: () => BrowserWindow | null,
  ownsWebContents: (wc: WebContents) => boolean,
): void {
  app.on("login", (...args) => {
    const [event, wc, , authInfo, callback] = args;
    if (!wc || !ownsWebContents(wc)) return;
    event.preventDefault();
    void promptBasicAuth(getParent(), authInfo).then((creds) => {
      if (creds) callback(creds.u, creds.p);
      else callback();
    });
  });

  app.on("certificate-error", (...args) => {
    const [event, wc, rawUrl, error, , callback] = args;
    if (!ownsWebContents(wc)) return;
    event.preventDefault();
    let host: string;
    try {
      host = new URL(rawUrl).host;
    } catch {
      callback(false);
      return;
    }
    if (allowedCertHosts.has(host)) {
      callback(true);
      return;
    }
    const parent = getParent();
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
      if (response === 1) allowedCertHosts.add(host);
      callback(response === 1);
    });
  });
}

import { app, BrowserWindow, globalShortcut, ipcMain, nativeTheme, Notification, screen, shell } from "electron";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { readFile, writeFile, mkdir, access, rename } from "node:fs/promises";
import type { NoteTarget, RunRecord, ServerMessage } from "@note-agent/shared";
import { ServerConnection } from "./server-connection.js";
import { startWidgetServer } from "./widget-server.js";
import { VAULT_NAME, todayFile } from "./config.js";
import { loadHudPrefs, writeHudPrefs } from "./hud-prefs.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

const WIDGET_PORT = Number(process.env.NOTE_AGENT_WIDGET_PORT ?? 4477);
/** Where the compiled widget bundles live (built on neutron, rsynced to photon by redeploy). */
function widgetDistDir(): string {
  return process.env.NOTE_AGENT_WIDGET_DIST ?? join(app.getAppPath(), "..", "..", "packages", "widget-host", "dist");
}

// Remote debugging (CDP) for headless GUI inspection over an SSH tunnel.
// Enable with NOTE_AGENT_DEBUG=1; port overridable via NOTE_AGENT_DEBUG_PORT.
if (process.env.NOTE_AGENT_DEBUG) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.NOTE_AGENT_DEBUG_PORT ?? "9222");
  app.commandLine.appendSwitch("remote-allow-origins", "*");
}

const OVERLAY_WIDTH = 640;
const OVERLAY_MIN_HEIGHT = 38;

let overlay: BrowserWindow | null = null;
const server = new ServerConnection();

// ---- two-finger scroll drag ---------------------------------------------
// Chrome picture-in-picture style: the renderer decides per gesture whether a two-finger
// scroll belongs to the content or moves the window; main does the moving and keeps the
// (hidden) cursor riding along by warping it. Needs the native addon in native/cursor.c
// (built by redeploy.sh / `pnpm build:native`); without it only the mouse-drag fallback works.
interface CursorAddon {
  warp(x: number, y: number): void;
  hide(): void;
  show(): void;
  startScrollMonitor(): boolean;
  getScrollState(): { gesture: number; seq: number; phase: number; momentumPhase: number };
}

const cursor: CursorAddon | null = (() => {
  if (process.platform !== "darwin") return null;
  try {
    const require = createRequire(import.meta.url);
    return require(join(__dirname, "../../native/build/Release/cursor.node")) as CursorAddon;
  } catch (err) {
    console.warn("[drag] native cursor addon unavailable:", (err as Error).message);
    return null;
  }
})();

const DRAG_SPEED = 2;
let dragging = false;
let dragOffset = { x: 0, y: 0 }; // cursor position relative to the window at drag start
let scrollMonitorStarted = false;

function endDrag(): void {
  if (!dragging) return;
  dragging = false;
  cursor?.show();
}

/** Move the pill by (dx, dy), clamped to the work area of the display it's on. Returns the
 *  new position, or null if there's no window. */
function moveOverlayBy(dx: number, dy: number): { x: number; y: number } | null {
  if (!overlay || overlay.isDestroyed()) return null;
  const b = overlay.getBounds();
  const { x: ax, y: ay, width: aw, height: ah } = screen.getDisplayMatching(b).workArea;
  const x = Math.max(ax, Math.min(ax + aw - b.width, Math.round(b.x + dx)));
  const y = Math.max(ay, Math.min(ay + ah - b.height, Math.round(b.y + dy)));
  overlay.setPosition(x, y);
  return { x, y };
}

function createOverlay(): BrowserWindow {
  const win = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_MIN_HEIGHT,
    show: false,
    frame: false,
    // Native macOS glass: the window IS the frosted pill (rounded + vibrancy),
    // web layer transparent on top. `transparent:false` is required for native
    // rounded corners + vibrancy to render together.
    transparent: false,
    vibrancy: "hud",
    visualEffectState: "active",
    resizable: false,
    movable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    roundedCorners: true,
    fullscreenable: false,
    // NSPanel (non-activating): takes key focus without activating the app, so summoning
    // never triggers macOS's "switch to a Space with this app's windows" jump.
    ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.mjs"),
      sandbox: false,
    },
  });

  win.setBackgroundColor("#00000000");

  win.setAlwaysOnTop(true, "screen-saver");
  // skipTransformProcessType: we're already an accessory app (setActivationPolicy), and the
  // transform otherwise briefly hides the window + reshuffles activation on every call.
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });

  // ⌘⌥I toggles a floating (detached) DevTools window when the overlay is focused.
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    // Shift+Escape backgrounds the overlay from anywhere in the window (not just the editor).
    if (input.shift && input.code === "Escape") {
      hideOverlay();
      event.preventDefault();
      return;
    }
    const mod = process.platform === "darwin" ? input.meta : input.control;
    // Match on physical key: Option+i is a dead key on macOS so input.key isn't "i".
    if (mod && input.alt && input.code === "KeyI") {
      if (win.webContents.isDevToolsOpened()) win.webContents.closeDevTools();
      else win.webContents.openDevTools({ mode: "detach" });
      event.preventDefault();
    }
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(join(__dirname, "../renderer/index.html"));
  }

  // Tell the renderer the current connection state as soon as it's ready.
  win.webContents.on("did-finish-load", () => win.webContents.send("connection", server.connected));

  // Stays on top and open until dismissed (⇧⎋) or toggled (⌃⌥Space) — no hide-on-blur.
  return win;
}

function positionOverlay(win: BrowserWindow): void {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const { x, y, width } = display.workArea;
  const bounds = win.getBounds();
  win.setPosition(Math.round(x + (width - bounds.width) / 2), Math.round(y + display.workArea.height * 0.22));
}

function showOverlay(): BrowserWindow {
  // Recreate if never made or destroyed (e.g. the user closed it with Cmd+W).
  if (!overlay || overlay.isDestroyed()) overlay = createOverlay();
  // Home position on every fresh summon: a drag holds only while the overlay stays
  // visible; hiding and re-summoning returns it to the canonical spot on the display
  // you're actually on — which is also what un-traps it from a stray desktop/monitor.
  if (!overlay.isVisible()) positionOverlay(overlay);
  // Re-assert Space pinning: macOS can quietly drop these across hide/show cycles,
  // which is how a window ends up stranded on one Space.
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  if (process.platform === "darwin") {
    // showInactive orders it in without activating the app; focus() on a panel then makes
    // it key without activation either — the frontmost app (and its Space) stays put.
    overlay.showInactive();
    overlay.focus();
  } else {
    overlay.show();
    overlay.focus();
  }
  return overlay;
}

/** Summon a fresh compose (⌃⌥Space) — a new session on next submit. */
function showCompose(): void {
  showOverlay().webContents.send("show-compose");
}

/** Summon focused on a specific session (notification click). */
function showSession(runId: string): void {
  showOverlay().webContents.send("focus-session", runId);
}

/** Summon straight into thread mode (⌥.) — the bar opens with `>` typed (docs/threads.md). */
function showThreads(): void {
  showOverlay().webContents.send("show-threads");
}

/** Summon hosting a vault widget (Alt+W) in a sandboxed iframe. */
function showWidget(appName: string): void {
  showOverlay().webContents.send("show-widget", appName);
}

function hideOverlay(): void {
  endDrag();
  // No app.hide() needed: the overlay is a non-activating panel, so the previously active
  // app never lost activation and gets key focus back as soon as the panel orders out.
  overlay?.hide();
}

// ---- threads HUD (docs/threads.md) -----------------------------------------------------
// A second, click-through window: glass over everything, on every Space, never focused.
// ⌥H toggles it; ⌥⇧H toggles move mode (solid + draggable); position and enabled state persist.

const HUD_WIDTH = 340;
let hud: BrowserWindow | null = null;
let hudEnabled = true;
let hudEmpty = true; // renderer reports "no live threads" → keep the pane hidden
let hudMove = false;

function saveHudPrefs(): void {
  if (!hud || hud.isDestroyed()) return;
  const [x, y] = hud.getPosition();
  writeHudPrefs({ x, y, enabled: hudEnabled });
}
const hudWanted = () => hudEnabled && !hudEmpty;

function createHud(): BrowserWindow {
  const prefs = loadHudPrefs();
  hudEnabled = prefs.enabled ?? true;
  const win = new BrowserWindow({
    width: HUD_WIDTH,
    height: 40,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    focusable: false,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    roundedCorners: false,
    ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
    webPreferences: { preload: join(__dirname, "../preload/index.mjs"), sandbox: false },
  });
  win.setBackgroundColor("#00000000");
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.setIgnoreMouseEvents(true, { forward: true });
  // Default home: top-right of the primary display, or wherever it was last dragged.
  if (typeof prefs.x === "number" && typeof prefs.y === "number") {
    win.setPosition(prefs.x, prefs.y);
  } else {
    const { x, y, width } = screen.getPrimaryDisplay().workArea;
    win.setPosition(x + width - HUD_WIDTH - 16, y + 12);
  }
  win.on("moved", saveHudPrefs);
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}#hud`);
  } else {
    void win.loadFile(join(__dirname, "../renderer/index.html"), { hash: "hud" });
  }
  return win;
}

function syncHudVisibility(): void {
  if (!hud || hud.isDestroyed()) return;
  if (hudWanted() || hudMove) {
    if (!hud.isVisible()) hud.showInactive();
  } else if (hud.isVisible()) {
    hud.hide();
  }
}

function toggleHud(): void {
  hudEnabled = !hudEnabled;
  if (!hudEnabled && hudMove) setHudMove(false);
  saveHudPrefs();
  syncHudVisibility();
}

function setHudMove(move: boolean): void {
  hudMove = move;
  if (!hud || hud.isDestroyed()) return;
  hud.setIgnoreMouseEvents(!move, move ? undefined : { forward: true });
  hud.webContents.send("hud-mode", move);
  syncHudVisibility();
}

function toggleOverlay(): void {
  if (overlay?.isVisible()) hideOverlay();
  else showCompose();
}

const DAILY_RE = /^\d{4}-\d{2}-\d{2}\.md$/;
let dailyOpenFallback: NodeJS.Timeout | null = null;

/** Background the overlay (like ⇧⎋) and open today's daily note in the Obsidian app.
 *  The overlay never invents the note: the server owns creation (from `_templates/daily.md`)
 *  and answers `daily.ready` with the exact bytes, which we mirror locally so Obsidian has the
 *  file before sync lands. Offline (or no answer in time) we just open — Obsidian's own Daily
 *  notes plugin, pointed at the same template, is the fallback creator there. */
function openDailyNote(): void {
  if (overlay?.isVisible()) hideOverlay();
  if (!server.connected) {
    openInObsidian(todayFile());
    return;
  }
  if (dailyOpenFallback) clearTimeout(dailyOpenFallback);
  dailyOpenFallback = setTimeout(() => {
    dailyOpenFallback = null;
    openInObsidian(todayFile());
  }, 2500);
  server.send({ type: "open_daily" });
}

/** `daily.ready`: mirror the server's bytes locally if the file isn't here yet, then open. */
async function onDailyReady(msg: { path: string; content: string }): Promise<void> {
  if (dailyOpenFallback) {
    clearTimeout(dailyOpenFallback);
    dailyOpenFallback = null;
  }
  const rel = msg.path;
  let wrote = false;
  const vault = await resolveVaultPath();
  if (vault) {
    const abs = join(vault, rel);
    try {
      await access(abs);
    } catch {
      try {
        await writeFile(abs, msg.content, "utf8");
        wrote = true;
      } catch {
        /* ignore; open may still work once synced */
      }
    }
  }
  const fileNoExt = rel.replace(/\.md$/, "");
  if (wrote) setTimeout(() => openInObsidian(fileNoExt), 400);
  else openInObsidian(fileNoExt);
}

function openInObsidian(fileNoExt: string): void {
  const url = `obsidian://open?vault=${encodeURIComponent(VAULT_NAME)}&file=${encodeURIComponent(fileNoExt)}`;
  void shell.openExternal(url);
}

/** Find the local path of the Obsidian vault from Obsidian's own config (photon). */
let cachedVaultPath: string | null = null;
async function resolveVaultPath(): Promise<string | null> {
  if (cachedVaultPath) return cachedVaultPath;
  try {
    const cfgPath = join(homedir(), "Library", "Application Support", "obsidian", "obsidian.json");
    const cfg = JSON.parse(await readFile(cfgPath, "utf8")) as { vaults?: Record<string, { path?: string }> };
    for (const v of Object.values(cfg.vaults ?? {})) {
      if (v.path?.split("/").pop() === VAULT_NAME) {
        cachedVaultPath = v.path;
        return v.path;
      }
    }
  } catch {
    /* config unreadable — fall back to open-only */
  }
  return null;
}

/** Ensure a note exists locally (on photon) so opening it beats sync latency, then open. */
async function openNote(msg: { path: string; create?: boolean; title?: string }): Promise<void> {
  const rel = msg.path.endsWith(".md") ? msg.path : `${msg.path}.md`;
  // Daily notes are never created here with a `# title` — the server owns their shape.
  if (msg.create && !DAILY_RE.test(rel)) {
    const vault = await resolveVaultPath();
    if (vault) {
      const abs = join(vault, rel);
      try {
        await mkdir(dirname(abs), { recursive: true });
        await access(abs).catch(async () => {
          await writeFile(abs, `# ${msg.title ?? rel.replace(/\.md$/, "")}\n`, "utf8");
        });
      } catch {
        /* ignore; open may still work once synced */
      }
    }
    // Give Obsidian's file watcher a beat to index the new file before opening.
    setTimeout(() => openInObsidian(rel.replace(/\.md$/, "")), 400);
  } else {
    openInObsidian(rel.replace(/\.md$/, ""));
  }
}

/** Move a note locally (on photon) so Obsidian sees it at its new path, then open it. */
async function moveNoteAndOpen(msg: { from: string; to: string }): Promise<void> {
  const from = msg.from.endsWith(".md") ? msg.from : `${msg.from}.md`;
  const to = msg.to.endsWith(".md") ? msg.to : `${msg.to}.md`;
  const vault = await resolveVaultPath();
  if (vault) {
    try {
      const fromAbs = join(vault, from);
      const toAbs = join(vault, to);
      await mkdir(dirname(toAbs), { recursive: true });
      const srcExists = await access(fromAbs)
        .then(() => true)
        .catch(() => false);
      const dstExists = await access(toAbs)
        .then(() => true)
        .catch(() => false);
      if (srcExists && !dstExists) await rename(fromAbs, toAbs);
    } catch {
      /* ignore; sync will reconcile */
    }
  }
  setTimeout(() => openInObsidian(to.replace(/\.md$/, "")), 400);
}

// ---- notifications ------------------------------------------------------

/** The server messages main acts on itself; every message is also forwarded to the renderers. */
const MAIN_TYPES = [
  "run.started",
  "run.event",
  "run.updated",
  "run.error",
  "open_note",
  "daily.ready",
  "move_note",
  "notify",
] as const;
type MainMessage = Extract<ServerMessage, { type: (typeof MAIN_TYPES)[number] }>;
const isMainMessage = (msg: ServerMessage): msg is MainMessage => (MAIN_TYPES as readonly string[]).includes(msg.type);

let activeNotification: Notification | null = null;
const runStatus = new Map<string, string>();
const runInfo = new Map<string, { note: string; request: string; edited: boolean }>();
// Scheduled runs speak only through NOTIFY — no generic working/done notifications.
const scheduledRuns = new Set<string>();

interface NotifyOpts {
  title: string;
  body: string;
  runId?: string;
  /** Show a native reply field that continues the session's thread. */
  reply?: boolean;
}

function notify(opts: NotifyOpts): void {
  if (!Notification.isSupported()) return;
  // Only surface notifications when the overlay is backgrounded — if it's up
  // front, you're already watching the run live.
  if (overlay?.isVisible()) return;
  activeNotification?.close();
  const n = new Notification({
    title: opts.title,
    body: opts.body,
    silent: true,
    hasReply: opts.reply ?? false,
    replyPlaceholder: "Reply to continue…",
    actions: opts.runId ? [{ type: "button", text: "Revert" }] : [],
  });
  const runId = opts.runId;
  if (runId) {
    n.on("click", () => showSession(runId));
    n.on("reply", (_e, text) => {
      if (text.trim()) server.send({ type: "followUp", runId, text });
    });
    n.on("action", (_e, index) => {
      if (index === 0) server.send({ type: "revert", runId });
    });
  }
  n.show();
  activeNotification = n;
}

function runningCount(): number {
  let c = 0;
  for (const s of runStatus.values()) if (s === "running") c++;
  return c;
}

/** Procedural +adds/−dels from a unified patch. */
function diffCounts(run: RunRecord): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const line of (run.diff ?? "").split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) add++;
    else if (line.startsWith("-") && !line.startsWith("---")) del++;
  }
  return { add, del };
}

function runChanged(run: RunRecord): boolean {
  const { add, del } = diffCounts(run);
  return add > 0 || del > 0;
}

/** Notification body: for edits, diff stat + summary; for answers, just the reply. */
function doneBody(run: RunRecord): string {
  const summary = (run.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
  if (!runChanged(run)) return summary || "done";
  const { add, del } = diffCounts(run);
  const stat = `+${add} −${del}`;
  return summary ? `${stat} · ${summary}` : stat;
}

/** Spec-authored message (e.g. a reminder) — always delivered. Native reply field +
 *  the SUGGEST replies as action buttons; click opens the full session. */
function notifyMessage(msg: Extract<ServerMessage, { type: "notify" }>): void {
  if (!Notification.isSupported()) return;
  const suggestions = msg.suggestions ?? [];
  const n = new Notification({
    title: "note-agent",
    body: msg.body,
    hasReply: true,
    replyPlaceholder: "Reply…",
    actions: suggestions.map((text) => ({ type: "button", text })),
  });
  // If the notify names a note, clicking opens it in Obsidian; else the session.
  n.on("click", () => (msg.open ? void openNote({ path: msg.open }) : showSession(msg.runId)));
  n.on("reply", (_e, text) => {
    if (text.trim()) server.send({ type: "followUp", runId: msg.runId, text });
  });
  n.on("action", (_e, index) => {
    const text = suggestions[index];
    if (text) server.send({ type: "followUp", runId: msg.runId, text });
  });
  n.show();
}

// ---- ipc ----------------------------------------------------------------

ipcMain.on("overlay:resize", (_e, height: number) => {
  if (!overlay) return;
  const h = Math.max(OVERLAY_MIN_HEIGHT, Math.ceil(height));
  const [w = OVERLAY_WIDTH] = overlay.getSize();
  overlay.setSize(w, h);
});

ipcMain.on("overlay:hide", () => hideOverlay());

ipcMain.on("hud:resize", (_e, height: number, empty: boolean) => {
  if (!hud || hud.isDestroyed()) return;
  hudEmpty = empty;
  const h = Math.max(24, Math.ceil(height));
  const [w = HUD_WIDTH, cur = 0] = hud.getSize();
  if (h !== cur) hud.setSize(w, h, false);
  syncHudVisibility();
});

ipcMain.on("drag:start", () => {
  if (!cursor || !overlay || overlay.isDestroyed()) return;
  const c = screen.getCursorScreenPoint();
  const [wx = 0, wy = 0] = overlay.getPosition();
  dragOffset = { x: c.x - wx, y: c.y - wy };
  dragging = true;
  cursor.hide();
});

ipcMain.on("drag:move", (_e, dx: number, dy: number) => {
  if (!dragging || !cursor) return;
  // Natural scrolling: fingers up → deltaY < 0 → window moves up.
  const p = moveOverlayBy(-dx * DRAG_SPEED, -dy * DRAG_SPEED);
  if (p) cursor.warp(p.x + dragOffset.x, p.y + dragOffset.y);
});

ipcMain.on("drag:end", () => endDrag());

// Mouse drag from the renderer: plain 1:1 pan, no cursor games.
ipcMain.on("drag:pan", (_e, dx: number, dy: number) => {
  moveOverlayBy(dx, dy);
});

// Trackpad gesture phases for the renderer's scroll-vs-drag decision. The NSEvent monitor
// lives in the addon; start it on first use (the app is ready by then). Returns null
// without the addon so the renderer falls back to its idle-timer heuristic.
ipcMain.on("drag:scroll-state", (event) => {
  if (!cursor) {
    event.returnValue = null;
    return;
  }
  if (!scrollMonitorStarted) {
    scrollMonitorStarted = true;
    if (!cursor.startScrollMonitor()) console.warn("[drag] scroll monitor failed to start");
  }
  event.returnValue = cursor.getScrollState();
});

ipcMain.on("capture:submit", (_e, payload: { text: string; target?: NoteTarget; clientId?: string }) => {
  // Don't hide — the overlay expands into the live session view.
  server.send({ type: "submit", text: payload.text, target: payload.target, clientId: payload.clientId });
});

ipcMain.on("capture:followup", (_e, payload: { runId: string; text: string; clientId?: string }) => {
  server.send({ type: "followUp", runId: payload.runId, text: payload.text, clientId: payload.clientId });
});

ipcMain.on("capture:confirm", (_e, payload: { runId: string }) => {
  server.send({ type: "confirmAction", runId: payload.runId });
});

ipcMain.on("proposal:approve", (_e, payload: { id: string }) => {
  server.send({ type: "proposal.approve", id: payload.id });
});

ipcMain.on("proposal:decline", (_e, payload: { id: string }) => {
  server.send({ type: "proposal.decline", id: payload.id });
});

ipcMain.on("settle:flush", () => {
  server.send({ type: "settle.flush" });
});

ipcMain.on("capture:retry", (_e, payload: { runId: string; feedback: string }) => {
  server.send({ type: "retry", runId: payload.runId, feedback: payload.feedback });
});

// ---- lifecycle ----------------------------------------------------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  void app.whenReady().then(() => {
    if (process.platform === "darwin") app.setActivationPolicy("accessory");
    // Force the dark vibrancy variant so the pill reads on light backgrounds.
    nativeTheme.themeSource = "dark";

    server.on((msg) => {
      if (!isMainMessage(msg)) return;
      switch (msg.type) {
        case "run.started": {
          runStatus.set(msg.run.id, "running");
          if (msg.run.initiator !== "user") {
            scheduledRuns.add(msg.run.id);
            break; // no generic notification — it surfaces via NOTIFY only
          }
          const request = msg.run.turns[msg.run.turns.length - 1]?.text ?? "";
          runInfo.set(msg.run.id, { note: basename(msg.run.notePath), request, edited: false });
          const n = runningCount();
          // Neutral until it actually edits — it may just be answering a question.
          notify({ title: "Working…", body: n > 1 ? `${n} running…` : request || "…", runId: msg.run.id });
          break;
        }
        case "run.event": {
          // The moment it actually edits a note, name it.
          if (msg.event.kind === "file_change" && !scheduledRuns.has(msg.runId)) {
            const info = runInfo.get(msg.runId);
            if (info && !info.edited) {
              info.edited = true;
              const note = msg.event.paths?.[0] ?? info.note;
              notify({ title: `Editing ${note}…`, body: info.request || note, runId: msg.runId });
            }
          }
          break;
        }
        case "run.updated": {
          runStatus.set(msg.run.id, msg.run.status);
          if (msg.run.initiator !== "user") break; // NOTIFY-only; no generic ping
          if (msg.run.status === "done") {
            const n = runningCount();
            const tail = n > 0 ? ` · ${n} still working` : "";
            const title = runChanged(msg.run) ? "Note updated" : "Answered";
            notify({ title, body: doneBody(msg.run) + tail, runId: msg.run.id, reply: true });
          } else if (msg.run.status === "error") {
            notify({ title: "Edit failed", body: msg.run.error ?? "unknown error", runId: msg.run.id });
          }
          break;
        }
        case "run.error":
          notify({ title: "Edit failed", body: msg.message, runId: msg.runId });
          break;
        case "open_note":
          void openNote(msg);
          break;
        case "daily.ready":
          void onDailyReady(msg);
          break;
        case "move_note":
          void moveNoteAndOpen(msg);
          break;
        case "notify":
          notifyMessage(msg);
          break;
      }
    });
    // Forward everything to any open renderer windows (after the handling above: listeners run in order).
    server.on((msg) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send("server:message", msg);
    });
    server.onStatus((connected) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send("connection", connected);
    });
    server.connect();

    // Serve compiled vault widgets over localhost for the overlay's sandboxed iframes.
    startWidgetServer(widgetDistDir(), WIDGET_PORT);

    // Widget data channel: the renderer's WidgetHost reads/writes its note's rows via the
    // server (single writer). All widget writes go through the server's lens `put`.
    ipcMain.handle("widget:get", (_e, app: string) => server.request({ type: "widget.get", app }));
    ipcMain.handle("widget:put", (_e, app: string, row: unknown, base?: unknown) =>
      server.request({ type: "widget.put", app, row, base }),
    );
    // Thread ops: deterministic server writes on the hot path (no LLM). Short timeout —
    // if neutron can't answer in 3s the bar shows the error rather than hanging.
    ipcMain.handle("thread:op", (_e, op: string, text?: string) =>
      server.request({ type: "thread.op", op, text }, 3000),
    );

    // ⌃⌥Space: plain ⌥Space belongs to the sidebar (apps/sidebar) now.
    globalShortcut.register("Control+Alt+Space", toggleOverlay);
    globalShortcut.register("Alt+Shift+Space", openDailyNote);
    globalShortcut.register("Alt+W", () => showWidget("time-block"));
    try {
      globalShortcut.register("Alt+.", showThreads);
    } catch (e) {
      console.warn("[overlay] could not register Alt+. for threads:", e);
    }
    globalShortcut.register("Alt+H", toggleHud);
    globalShortcut.register("Alt+Shift+H", () => setHudMove(!hudMove));
    overlay = createOverlay();
    hud = createHud();
    // Start watching trackpad phases now so even the first gesture has boundaries.
    if (cursor) {
      scrollMonitorStarted = true;
      if (!cursor.startScrollMonitor()) console.warn("[drag] scroll monitor failed to start");
    }

    // In debug mode, show immediately so CDP can inspect it without a keypress.
    if (process.env.NOTE_AGENT_DEBUG) {
      overlay.once("ready-to-show", () =>
        process.env.NOTE_AGENT_SHOW_WIDGET ? showWidget(process.env.NOTE_AGENT_SHOW_WIDGET) : showCompose(),
      );
    }
  });

  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    server.dispose();
  });

  // Overlay app: no windows in dock; don't quit on all-closed.
  app.on("window-all-closed", () => {
    /* listening at all is what keeps Electron from quitting */
  });
}

function basename(p: string): string {
  return p.split("/").pop() ?? p;
}

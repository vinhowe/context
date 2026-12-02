import { BrowserWindow, desktopCapturer, type DesktopCapturerSource, type Session, type WebContents } from "electron";
import { buildPickerHtml, type PickerItem } from "./media-picker-html.js";

export interface CaptureTab {
  readonly id: number;
  readonly title: string;
  readonly url: string;
  readonly wc: WebContents;
}

interface PickResult {
  readonly kind: "tab" | "window" | "screen";
  readonly id: string;
  readonly audio: boolean;
}

function hostOf(raw: string): string {
  try {
    return new URL(raw).host || raw;
  } catch {
    return raw;
  }
}

async function tabThumb(wc: WebContents): Promise<string> {
  try {
    const img = await wc.capturePage();
    return img.resize({ width: 320 }).toDataURL();
  } catch {
    return "";
  }
}

async function collectPickerItems(
  tabs: readonly CaptureTab[],
): Promise<{ items: PickerItem[]; sources: DesktopCapturerSource[]; desktopError: string }> {
  const tabItems: PickerItem[] = await Promise.all(
    tabs.map(async (t) => ({
      kind: "tab" as const,
      id: String(t.id),
      name: t.title,
      subtitle: hostOf(t.url),
      thumb: await tabThumb(t.wc),
    })),
  );

  let sources: DesktopCapturerSource[] = [];
  let desktopError = "";
  try {
    sources = await desktopCapturer.getSources({
      types: ["window", "screen"],
      thumbnailSize: { width: 320, height: 200 },
    });
  } catch (err) {
    desktopError = err instanceof Error ? err.message : "Screen Recording permission required";
  }

  const desktopItems: PickerItem[] = sources.map((s) => ({
    kind: s.id.startsWith("screen:") ? "screen" : "window",
    id: s.id,
    name: s.name,
    subtitle: s.id.startsWith("screen:") ? "Entire display" : "Application window",
    thumb: s.thumbnail.toDataURL(),
  }));

  return { items: [...tabItems, ...desktopItems], sources, desktopError };
}

function parsePick(raw: string): PickResult | null {
  try {
    const parsed = JSON.parse(raw) as { kind?: unknown; id?: unknown; audio?: unknown } | null;
    if (!parsed || typeof parsed.id !== "string") return null;
    if (parsed.kind !== "tab" && parsed.kind !== "window" && parsed.kind !== "screen") return null;
    return { kind: parsed.kind, id: parsed.id, audio: parsed.audio === true };
  } catch {
    return null;
  }
}

function showPickerModal(
  parent: BrowserWindow | null,
  items: readonly PickerItem[],
  desktopError: string,
): Promise<PickResult | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: PickResult | null) => {
      if (settled) return;
      settled = true;
      if (!modal.isDestroyed()) modal.close();
      resolve(res);
    };

    const modal = new BrowserWindow({
      ...(parent && !parent.isDestroyed() ? { parent, modal: true } : {}),
      width: 680,
      height: 520,
      title: "Choose what to share",
      backgroundColor: "#171717",
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    modal.on("closed", () => finish(null));
    modal.webContents.on("page-title-updated", (e, title) => {
      if (!title.startsWith("PICK:")) return;
      e.preventDefault();
      finish(parsePick(title.slice(5)));
    });
    void modal.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildPickerHtml(items, desktopError))}`);
  });
}

function resolveStreams(
  pick: PickResult | null,
  tabs: readonly CaptureTab[],
  sources: readonly DesktopCapturerSource[],
): Electron.Streams {
  if (!pick) return {};
  if (pick.kind === "tab") {
    const tab = tabs.find((t) => String(t.id) === pick.id);
    if (!tab || tab.wc.isDestroyed()) return {};
    const frame = tab.wc.mainFrame;
    return pick.audio ? { video: frame, audio: frame, enableLocalEcho: true } : { video: frame };
  }
  const source = sources.find((s) => s.id === pick.id);
  return source ? { video: source } : {};
}

export function installDisplayMediaPicker(
  browserSession: Session,
  getParent: () => BrowserWindow | null,
  getTabs: () => CaptureTab[],
): void {
  browserSession.setDisplayMediaRequestHandler((_request, callback) => {
    const tabs = getTabs();
    void collectPickerItems(tabs)
      .then(async ({ items, sources, desktopError }) => {
        const pick = await showPickerModal(getParent(), items, desktopError);
        callback(resolveStreams(pick, tabs, sources));
      })
      .catch(() => callback({}));
  });
}

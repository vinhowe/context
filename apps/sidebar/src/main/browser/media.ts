import { desktopCapturer, type DesktopCapturerSource, type Session, type WebContents } from "electron";
import type { DisplayMediaItem, DisplayMediaPick } from "../../shared/browser-overlay.js";
import type { BrowserOverlayHost } from "./overlay.js";

export interface CaptureTab {
  readonly id: number;
  readonly title: string;
  readonly url: string;
  readonly wc: WebContents;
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
): Promise<{ items: DisplayMediaItem[]; sources: DesktopCapturerSource[]; desktopError: string }> {
  const tabItems: DisplayMediaItem[] = await Promise.all(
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

  const desktopItems: DisplayMediaItem[] = sources.map((s) => ({
    kind: s.id.startsWith("screen:") ? "screen" : "window",
    id: s.id,
    name: s.name,
    subtitle: s.id.startsWith("screen:") ? "Entire display" : "Application window",
    thumb: s.thumbnail.toDataURL(),
  }));

  return { items: [...tabItems, ...desktopItems], sources, desktopError };
}

function resolveStreams(
  pick: DisplayMediaPick | null,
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
  overlays: BrowserOverlayHost,
  getTabs: () => CaptureTab[],
): void {
  browserSession.setDisplayMediaRequestHandler((_request, callback) => {
    const tabs = getTabs();
    void collectPickerItems(tabs)
      .then(async ({ items, sources, desktopError }) => {
        const pick = await overlays.requestDisplayMedia(items, desktopError);
        callback(resolveStreams(pick, tabs, sources));
      })
      .catch(() => callback({}));
  });
}

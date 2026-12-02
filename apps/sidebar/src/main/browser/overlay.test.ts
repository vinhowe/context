import { describe, expect, it, vi } from "vitest";
import { clampPopoverPosition, OVERLAY_META, type BrowserOverlaySpec } from "../../shared/browser-overlay.js";
import { BrowserOverlayHost } from "./overlay.js";

describe("browser overlay layout and state coordination", () => {
  it("clamps anchored popover coordinates inside viewport edges", () => {
    const clamped = clampPopoverPosition({ x: 1150, y: 12, width: 28, height: 28 }, OVERLAY_META.downloads.width, {
      width: 1200,
      height: 800,
    });
    expect(clamped.left).toBe(818);
    expect(clamped.top).toBe(46);
  });

  it("toggles anchored popovers and resolves main-process permission and basic-auth prompts", async () => {
    const states: BrowserOverlaySpec[] = [];
    const host = new BrowserOverlayHost({
      getSiteInfo: () => null,
      onStateChanged: (spec) => states.push(spec),
      onDownloadAction: vi.fn(),
      onClearDownloads: vi.fn(),
      onPermissionSet: vi.fn(),
      onCertRevoke: vi.fn(),
    });

    const anchor = { x: 900, y: 12, width: 28, height: 28 };
    host.openAnchored("downloads", anchor);
    expect(host.state()).toEqual({ kind: "downloads", anchor });
    host.openAnchored("downloads", anchor);
    expect(host.state()).toEqual({ kind: "none" });

    const permPromise = host.requestPermission({
      origin: "https://meet.google.com",
      permission: "media",
      detail: "Cam",
    });
    const permState = host.state();
    expect(permState.kind).toBe("permission");
    if (permState.kind === "permission") {
      host.handleAction({
        type: "permission-decide",
        requestId: permState.prompt.requestId,
        decision: "allow",
        remember: true,
      });
    }
    expect(await permPromise).toEqual({ decision: "allow", remember: true });
    expect(host.state()).toEqual({ kind: "none" });

    const authPromise = host.requestBasicAuth("example.com", "Admin");
    host.close();
    expect(await authPromise).toBeNull();
    expect(states.at(-1)).toEqual({ kind: "none" });
  });
});

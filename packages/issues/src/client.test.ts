import { describe, expect, it } from "vitest";
import { issueAssetUrl, parseBuildInfoSummary, parseVerifyBuildStatus } from "./client.ts";
import { copyDecisionsToCatalog, parseCatalogToml, serializeCatalogToml } from "./copy-catalog.ts";
import { dedupAttachments, mimeToAssetExt, newIssueId, newOpId, sha256Hex } from "./ids.ts";

describe("issues client wire parsers", () => {
  it("normalizes base URLs and attachment shapes", () => {
    expect(issueAssetUrl("https://hub.example///", { sha: "a".repeat(64), ext: "png" })).toBe(
      `https://hub.example/issues/assets/${"a".repeat(64)}.png`,
    );
    expect(issueAssetUrl("", "abc.png")).toBe("/issues/assets/abc.png");
  });

  it("validates build-info payloads", () => {
    expect(parseBuildInfoSummary(null)).toBeNull();
    expect(parseBuildInfoSummary({ sha: "" })).toBeNull();
    expect(
      parseBuildInfoSummary({
        sha: "abcdef1",
        subject: "Fix toolbar",
        onMain: true,
        includedVerify: [
          { id: "ctx-123456", title: "Fix A", app: "canvas-web", fixSha: "1111111" },
          { id: "", title: "bad", fixSha: "2222222" },
        ],
        missingVerifyCount: 2.4,
      }),
    ).toEqual({
      sha: "abcdef1",
      subject: "Fix toolbar",
      onMain: true,
      includedVerify: [{ id: "ctx-123456", title: "Fix A", app: "canvas-web", fixSha: "1111111" }],
      missingVerifyCount: 2,
    });
  });

  it("validates single and multi-target verify statuses", () => {
    expect(parseVerifyBuildStatus({ state: "bogus", targetApp: "sidebar" })).toBeNull();
    expect(
      parseVerifyBuildStatus({
        state: "staged",
        targetApp: "sidebar",
        fixSha: "deadbee",
        runningSha: "0000000",
        stagedSha: "deadbee",
        targets: [
          { app: "sidebar", state: "staged", runningSha: "0000000", stagedSha: "deadbee", device: "photon" },
          { app: "canvas-web", state: "live", stagedSha: null },
        ],
      }),
    ).toEqual({
      state: "staged",
      targetApp: "sidebar",
      fixSha: "deadbee",
      runningSha: "0000000",
      stagedSha: "deadbee",
      targets: [
        { app: "sidebar", state: "staged", runningSha: "0000000", stagedSha: "deadbee", device: "photon" },
        { app: "canvas-web", state: "live", stagedSha: null },
      ],
    });
  });
});

describe("copy-catalog and ids helpers", () => {
  it("round-trips TOML and projects CopyDecision maps", () => {
    const raw = serializeCatalogToml({
      "b.label": { status: "approved", template: "Save", variants: { short: "Ok" } },
      "a.label": { status: "draft", template: 'Hello "world"' },
    });
    expect(parseCatalogToml(raw)).toEqual({
      "a.label": { status: "draft", template: 'Hello "world"' },
      "b.label": { status: "approved", template: "Save", variants: { short: "Ok" } },
    });
    const map = new Map([
      [
        "ui.save",
        {
          copyId: "ui.save",
          status: "approved" as const,
          template: "Save",
          at: "2026-01-01T00:00:00Z",
          actor: "vin",
          device: "mac",
        },
      ],
    ]);
    expect(copyDecisionsToCatalog(map)).toEqual({ "ui.save": { status: "approved", template: "Save" } });
  });

  it("generates canonical IDs, SHA-256 digests, MIME extensions, and first-wins dedupe", async () => {
    expect(newIssueId()).toMatch(/^ctx-[0-9a-f]{6}$/);
    expect(newOpId()).toMatch(/^op-[0-9a-z]+-[0-9a-f]{8}$/);
    expect(await sha256Hex(new Uint8Array())).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(mimeToAssetExt("image/jpeg")).toBe("jpg");
    expect(mimeToAssetExt("image/svg+xml; charset=utf-8")).toBe("svg");
    expect(mimeToAssetExt("image/not-valid-ext!")).toBe("png");
    const sha = "a".repeat(64);
    expect(
      dedupAttachments([
        { sha, ext: "png", caption: "first" },
        { sha, ext: "png", caption: "second" },
      ]),
    ).toEqual([{ sha, ext: "png", caption: "first" }]);
  });
});

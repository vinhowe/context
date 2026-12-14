import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "./cli.ts";
import { buildReviewGroups, formatReviewText, renderReviewHtml } from "./review.ts";
import { IssueStore } from "./store.ts";

function makeTempDir(prefix: string): string {
  const dir = join(tmpdir(), `${prefix}-${String(process.pid)}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe("issue review", () => {
  it("groups verify items by surface, reports verification-history status including patch-match, and renders HTML", () => {
    const dir = makeTempDir("issues-review-");
    try {
      const store = new IssueStore(dir);
      const pngPath = join(dir, "after.png");
      writeFileSync(pngPath, Buffer.from("fake-png-bytes"));
      const att = store.assets.storeFile(pngPath, "after");

      store.append([
        {
          opId: "op-1",
          at: "2026-12-13T10:00:00Z",
          actor: "agent",
          device: "neutron",
          issueId: "ctx-111111",
          type: "create",
          title: "Fix sidebar focus sync\n\n[perf] extra detail",
          app: "sidebar",
        },
        {
          opId: "op-2",
          at: "2026-12-13T10:05:00Z",
          actor: "agent",
          device: "neutron",
          issueId: "ctx-111111",
          type: "attach",
          attachment: att,
        },
        {
          opId: "op-3",
          at: "2026-12-13T10:06:00Z",
          actor: "agent",
          device: "neutron",
          issueId: "ctx-111111",
          type: "update",
          status: "verify",
          commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          note: "Synced pane focus cleanly.",
          proof: "vitest passed",
        },
        {
          opId: "op-4",
          at: "2026-12-13T10:10:00Z",
          actor: "agent",
          device: "neutron",
          issueId: "ctx-222222",
          type: "create",
          title: "Fix iPad selection bar",
          app: "canvas-ipad",
        },
        {
          opId: "op-5",
          at: "2026-12-13T10:11:00Z",
          actor: "agent",
          device: "neutron",
          issueId: "ctx-222222",
          type: "update",
          status: "verify",
          commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          note: "Aligned selection controls.",
        },
      ]);

      const groups = buildReviewGroups(store.project(), {
        assetPath: (name) => store.assets.path(name),
        historyRows: [
          {
            id: "ctx-111111",
            recorded: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            status: "ancestor",
            matched: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          },
          {
            id: "ctx-222222",
            recorded: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            status: "patch-match",
            matched: "cccccccccccccccccccccccccccccccccccccccc",
          },
        ],
      });

      expect(groups.map((g) => g.surface)).toEqual(["sidebar", "canvas-ipad"]);
      expect(groups[0]?.items[0]?.historyStatus).toBe("ancestor");
      expect(groups[1]?.items[0]?.historyStatus).toBe("patch-match");
      expect(groups[1]?.items[0]?.matchedCommit).toBe("cccccccccccccccccccccccccccccccccccccccc");

      const meta = { againstRef: "main", targetCommit: "dddddddddddddddddddddddddddddddddddddddd" };
      const text = formatReviewText(groups, meta);
      expect(text).toMatch(/against main \(dddddddd\)/);
      expect(text).toMatch(/## sidebar \(1\)/);
      expect(text).toMatch(/ctx-111111  Fix sidebar focus sync \[aaaaaaaa, ancestor, 1 attachment\(s\)\]/);
      expect(text).toMatch(/ctx-222222.*patch-match cccccccc/);

      const html = renderReviewHtml(groups, meta);
      expect(html).toMatch(/Verification Review \(2\) against main \(dddddddd\)/);
      expect(html).toMatch(/patch-match cccccccc/);
      expect(html).toMatch(/data:image\/png;base64,/);
      expect(html).toMatch(/Approve \(c\)/);

      const htmlOut = join(dir, "out.html");
      const lines: string[] = [];
      const code = runCli(["review", "--html", htmlOut], {
        dir,
        cwd: dir,
        out: (s) => lines.push(s),
        err: (s) => lines.push(s),
      });
      expect(code).toBe(0);
      expect(existsSync(htmlOut)).toBe(true);
      expect(readFileSync(htmlOut, "utf8")).toMatch(/ctx-111111/);

      const badErrors: string[] = [];
      const badCode = runCli(["review", "--against", "nonexistent-ref"], {
        dir,
        cwd: dir,
        out: () => undefined,
        err: (s) => badErrors.push(s),
      });
      expect(badCode).toBe(1);
      expect(badErrors[0]).toMatch(/Cannot resolve verification target/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

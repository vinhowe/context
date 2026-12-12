import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(LIB_DIR, "../../../../../..");

function readLib(name: string): string {
  return readFileSync(resolve(LIB_DIR, name), "utf8");
}

describe("structural gutter baseline alignment (i-f69264)", () => {
  it("defines @utility cap-box in @context/ui-theme using 1cap on vertical-align: baseline", () => {
    const theme = readFileSync(resolve(REPO_ROOT, "packages/ui-theme/theme.css"), "utf8");
    expect(theme).toMatch(/@utility cap-box\s*\{[\s\S]*height:\s*1cap;[\s\S]*vertical-align:\s*baseline;/);
  });

  it("routes both Bullet and CrossPosts through GutterMark backed by cap-box with zero pixel/em nudges", () => {
    const gutterMark = readLib("GutterMark.svelte");
    expect(gutterMark).toContain("cap-box");
    expect(gutterMark).not.toMatch(/-top-\[/);

    const bullet = readLib("Bullet.svelte");
    expect(bullet).toContain("<GutterMark");
    expect(bullet).not.toMatch(/-top-\[/);
    expect(bullet).not.toContain("align-middle");

    const crossPosts = readLib("CrossPosts.svelte");
    expect(crossPosts).toContain("<GutterRow");
    expect(crossPosts).toContain("<GutterMark");
    expect(crossPosts).not.toMatch(/-top-\[/);
    expect(crossPosts).not.toMatch(/\bh-4\b/);
  });

  it("shares GutterRow and top-aligned flex rows across outline row types", () => {
    const gutterRow = readLib("GutterRow.svelte");
    expect(gutterRow).toMatch(/items-start/);
    expect(gutterRow).toMatch(/self-stretch/);

    for (const file of ["Entry.svelte", "NewRow.svelte", "CrossPosts.svelte"]) {
      expect(readLib(file)).toContain("<GutterRow");
    }

    for (const file of ["GlanceHeading.svelte", "QuietRow.svelte"]) {
      expect(readLib(file)).toMatch(/flex w-full items-start gap-1/);
    }

    // Indented timeline rows must not be separated by flex-col vertical gaps,
    // which slice GutterRow's `-top-0.5 -bottom-0.5` indent rails into dashes.
    const taskCard = readLib("timeline/TimelineTaskCard.svelte");
    expect(taskCard).not.toMatch(/flex-col\s+gap-/);
  });

  it("routes all workspace sidebar rows through SidebarTreeRow with out-of-flow hover actions", () => {
    const shell = readLib("timeline/SidebarTreeRow.svelte");
    expect(shell).toContain("<GutterRow");
    expect(shell).toContain("data-row-action");
    expect(shell).toMatch(/data-row-action[\s\S]*?\babsolute\b/);
    expect(shell).toMatch(/data-row-trailing[\s\S]*?group-hover\/row:opacity-0/);
    expect(shell).not.toMatch(/data-row-trailing[\s\S]*?group-hover\/row:hidden/);

    const sidebarRows = [
      "timeline/AllWorkspaceSidebar.svelte",
      "timeline/TaskTimelineSidebar.svelte",
      "timeline/TimelineTaskCard.svelte",
      "timeline/TimelineItemRow.svelte",
      "timeline/TimelineClosedTabs.svelte",
    ];
    for (const file of sidebarRows) {
      const source = readLib(file);
      expect(source, `${file} must route rows through SidebarTreeRow`).toContain("SidebarTreeRow");
      expect(
        source,
        `${file} must not hand-roll <GutterRow directly (use SidebarTreeRow so row geometry stays unified)`,
      ).not.toContain("<GutterRow");
      expect(source, `${file} must not toggle display on hover in normal flex flow`).not.toMatch(
        /group-hover(?:\/[a-z-]+)?:(?:hidden|flex|inline-flex|block|inline-block)\b/,
      );
    }
  });
});

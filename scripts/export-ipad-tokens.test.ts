import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import {
  buildIpadCatalogJson,
  buildIpadTokensSwift,
  oklchToDisplayP3,
  parseThemeTokens,
} from "./export-ipad-tokens.ts";

const ROOT = resolve(import.meta.dirname, "..");
const THEME_CSS = join(ROOT, "packages/ui-theme/theme.css");
const IPAD_SOURCES = join(ROOT, "apps/canvas-ipad/Sources");

function walkSwiftFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSwiftFiles(full, out);
    else if (entry.name.endsWith(".swift")) out.push(full);
  }
  return out;
}

void describe("export-ipad-tokens", () => {
  void it("converts OKLCH -> Display P3 (exact C = 0 neutrality + wide-gamut P3 preservation)", () => {
    const white = oklchToDisplayP3(1, 0, 0, 0.94);
    assert.equal(white.r, 1);
    assert.equal(white.g, 1);
    assert.equal(white.b, 1);
    assert.equal(white.a, 0.94);

    const obsidian = oklchToDisplayP3(0.22, 0, 0, 0.88);
    assert.equal(obsidian.r, obsidian.g);
    assert.equal(obsidian.g, obsidian.b);
    assert.ok(obsidian.r > 0.1 && obsidian.r < 0.14);
    assert.equal(obsidian.a, 0.88);

    // Wide-gamut P3 green (rSrgb < 0 -> clips to 0 in sRGB) stays strictly > 0 in Display P3.
    const p3Green = oklchToDisplayP3(0.85, 0.31, 145);
    assert.ok(p3Green.r > 0 && p3Green.r < 0.45);
    assert.ok(p3Green.g > 0.9 && p3Green.g <= 1);
    assert.ok(p3Green.b > 0 && p3Green.b < 0.45);
  });

  void it("resolves concentric geometry formulas from theme.css", () => {
    const { geometry } = parseThemeTokens(readFileSync(THEME_CSS, "utf8"));
    const byName = new Map(geometry.map((g) => [g.name, g.px]));
    assert.equal(byName.get("insetBar"), 4);
    assert.equal(byName.get("insetDock"), 5);
    assert.equal(byName.get("insetPanel"), 12);
    assert.equal(byName.get("radiusControl"), 6);
    assert.equal(byName.get("radiusPodControl"), 10);
    assert.equal(byName.get("radiusPod"), 14);
    assert.equal(byName.get("radiusDockTile"), 11);
    assert.equal(byName.get("radiusDock"), 16);
    assert.equal(byName.get("radiusDialog"), 18);
  });

  void it("mandates continuous squircle corners across Web CSS and iPad SwiftUI", () => {
    const theme = readFileSync(THEME_CSS, "utf8");
    assert.match(
      theme,
      /@supports\s*\(corner-shape:\s*superellipse\(1\.7\)\)[\s\S]*?corner-shape:\s*superellipse\(1\.7\);/,
      "theme.css must enforce Apple-matched corner-shape: superellipse(1.7) with @supports radius compensation",
    );
    assert.match(
      theme,
      /@utility\s+rounded-full\s*\{[\s\S]*?corner-shape:\s*round;/,
      "theme.css must keep rounded-full circular (corner-shape: round)",
    );

    const nonContinuous: string[] = [];
    for (const file of walkSwiftFiles(IPAD_SOURCES)) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/RoundedRectangle\(([^)]*)\)/g)) {
        if (!m[1]?.includes("style: .continuous")) {
          nonContinuous.push(`${file.slice(ROOT.length + 1)}: ${m[0]}`);
        }
      }
    }
    assert.deepEqual(
      nonContinuous,
      [],
      "All iPad SwiftUI RoundedRectangle shapes must specify style: .continuous (squircle parity)",
    );
  });

  void it("emits valid Swift design tokens from packages/ui-theme/theme.css", () => {
    const swift = buildIpadTokensSwift();
    assert.match(swift, /enum DesignTokens \{/);
    assert.match(swift, /static let radiusPod: CGFloat = 14/);
    assert.match(swift, /static let background = DesignTokenColor\(/);
    assert.match(swift, /static let podInvertedRim = DesignTokenColor\(/);
  });

  void it("filters and serializes copy/catalog.toml into iPad Catalog.json", () => {
    const sample = buildIpadCatalogJson(
      [
        '[entries."sidebar.hidden"]',
        'status = "draft"',
        'template = "Ignored"',
        '[entries."agents.hidden"]',
        'status = "draft"',
        'template = "Ignored"',
        '[entries."status.sync"]',
        'status = "approved"',
        '[entries."status.sync".variants]',
        'online = "Synced"',
      ].join("\n"),
    );
    assert.deepEqual(JSON.parse(sample), {
      "status.sync": { status: "approved", variants: { online: "Synced" } },
    });

    const full = JSON.parse(buildIpadCatalogJson()) as Record<string, unknown>;
    const keys = Object.keys(full);
    assert.ok(keys.length > 0, "Catalog.json must contain Canvas entries");
    assert.equal(
      keys.some((k) => k.startsWith("sidebar.") || k.startsWith("agents.")),
      false,
      "Catalog.json must exclude sidebar.* and agents.* entries",
    );
  });
});

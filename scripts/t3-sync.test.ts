import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseBumpArgs, updateRootWorkspaceYaml, updateSidebarPackageJson } from "./bump-t3.ts";
import { checkT3Sync, parseYamlSectionMap } from "./invariants-repo-rules.ts";
import { syncVendorNodeModules } from "./prepare-worktree.ts";

const PIN_SHA = "e0064f86030320d3f370da4e4160919eef5f3a2f";
const OTHER_SHA = "c0eed7328db2609e5a535be704e90638aef1c111";
const SIDEBAR_PKG = JSON.stringify({ dependencies: { t3: "0.1.13" } });
const RELEASE_PIN = JSON.stringify({ version: "0.1.13", commit: PIN_SHA });
const ROOT_WORKSPACE = `
catalog:
  "@effect/platform-node": "4.1.6"
  effect: "4.1.6"

overrides:
  effect: "4.1.6"
  "@effect/platform-node": "4.1.6"
`;
const VENDOR_WORKSPACE = `
catalog:
  "@effect/platform-node": 4.1.6
  effect: 4.1.6
`;

void describe("T3 version sync invariant", () => {
  void it("parses quoted and unquoted YAML catalog/override entries", () => {
    const map = parseYamlSectionMap(
      `catalog:\n  "@effect/platform-node": "4.1.6" # inline\n  effect: 4.1.6\noverrides:\n  effect: "9.9.9"\n`,
      "catalog",
    );
    assert.equal(map.get("@effect/platform-node"), "4.1.6");
    assert.equal(map.get("effect"), "4.1.6");
    assert.equal(map.size, 2);
  });

  void it("passes when sidebar t3, release pin, vendor/t3code SHA, and effect versions are lockstepped and clean", () => {
    const problems = checkT3Sync({
      sidebarPackageJson: SIDEBAR_PKG,
      rootWorkspaceYaml: ROOT_WORKSPACE,
      releasePinJson: RELEASE_PIN,
      vendorCommitSha: PIN_SHA,
      vendorWorkspaceYaml: VENDOR_WORKSPACE,
      vendorDirtyStatus: "",
    });
    assert.deepEqual(problems, []);
  });

  void it("flags release pin mismatch, submodule SHA drift, effect drift, and dirty vendor/t3code", () => {
    const problems = checkT3Sync({
      sidebarPackageJson: JSON.stringify({ dependencies: { t3: "0.1.13" } }),
      rootWorkspaceYaml: `
catalog:
  "@effect/platform-node": "4.1.6"
  effect: "4.1.6"
overrides:
  effect: "4.1.5"
  "@effect/platform-node": "4.1.6"
`,
      releasePinJson: JSON.stringify({ version: "0.1.14", commit: PIN_SHA }),
      vendorCommitSha: OTHER_SHA,
      vendorWorkspaceYaml: `
catalog:
  "@effect/platform-node": 4.2.0
  effect: 4.2.0
`,
      vendorDirtyStatus: " M packages/contracts/src/index.ts\n",
    });
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["invariant/t3-version-sync", "pin-t3-version"],
        ["invariant/t3-version-sync", "vendor-t3-commit"],
        ["invariant/t3-version-sync", "overrides:effect"],
        ["invariant/t3-version-sync", "vendor:effect"],
        ["invariant/t3-version-sync", "vendor:@effect/platform-node"],
        ["invariant/t3-version-sync", "vendor-readonly"],
      ],
    );
  });

  void it("rejects ranged semver in apps/sidebar dependencies.t3", () => {
    const problems = checkT3Sync({
      sidebarPackageJson: JSON.stringify({ dependencies: { t3: "^0.1.13" } }),
      rootWorkspaceYaml: ROOT_WORKSPACE,
      releasePinJson: RELEASE_PIN,
      vendorCommitSha: null,
      vendorWorkspaceYaml: null,
      vendorDirtyStatus: null,
    });
    assert.deepEqual(
      problems.map((p) => p.subject),
      ["sidebar-t3-dep"],
    );
  });
});

void describe("syncVendorNodeModules", () => {
  void it("symlinks node_modules when lockfiles match and detaches stale symlinks when they diverge", () => {
    const root = mkdtempSync(join(tmpdir(), "prepare-worktree-test-"));
    try {
      const source = join(root, "main-t3");
      const target = join(root, "wt-t3");
      mkdirSync(join(source, "node_modules"), { recursive: true });
      mkdirSync(join(source, "packages/client-runtime/node_modules"), { recursive: true });
      mkdirSync(join(target, "packages/client-runtime"), { recursive: true });
      writeFileSync(join(source, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
      writeFileSync(join(target, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");

      assert.equal(syncVendorNodeModules(source, target), "linked");
      assert.equal(lstatSync(join(target, "node_modules")).isSymbolicLink(), true);
      assert.equal(lstatSync(join(target, "packages/client-runtime/node_modules")).isSymbolicLink(), true);

      // Diverge the worktree lockfile: stale symlinks into main must be unlinked cleanly.
      writeFileSync(join(target, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n# bumped\n", "utf8");
      assert.equal(syncVendorNodeModules(source, target), "detached");
      assert.equal(existsSync(join(target, "node_modules")), false);
      assert.equal(existsSync(join(target, "packages/client-runtime/node_modules")), false);

      // Real worktree-local node_modules directories must be preserved when lockfiles differ.
      mkdirSync(join(target, "node_modules"), { recursive: true });
      assert.equal(syncVendorNodeModules(source, target), "detached");
      assert.equal(lstatSync(join(target, "node_modules")).isDirectory(), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

void describe("bump-t3 CLI transforms", () => {
  void it("parses version, v-prefix, and flags cleanly and rejects invalid inputs", () => {
    assert.deepEqual(parseBumpArgs(["v0.2.0", "--dry-run", "--no-install"]), {
      version: "0.2.0",
      latest: false,
      dryRun: true,
      noInstall: true,
      help: false,
    });
    assert.deepEqual(parseBumpArgs(["--latest"]), {
      version: null,
      latest: true,
      dryRun: false,
      noInstall: false,
      help: false,
    });
    assert.throws(() => parseBumpArgs(["not-semver"]), /Invalid semver/);
    assert.throws(() => parseBumpArgs(["--bogus"]), /Unknown flag/);
  });

  void it("updates apps/sidebar/package.json t3 version without reformatting unrelated lines", () => {
    const input = '{\n  "dependencies": {\n    "marked": "catalog:",\n    "t3": "0.1.13"\n  }\n}\n';
    const updated = updateSidebarPackageJson(input, "0.2.0");
    assert.equal(updated, '{\n  "dependencies": {\n    "marked": "catalog:",\n    "t3": "0.2.0"\n  }\n}\n');
  });

  void it("updates t3 exclude and optionally aligns effect across catalog, overrides, and excludes", () => {
    const yaml = [
      "catalog:",
      '  "@effect/platform-node": "4.1.6"',
      '  effect: "4.1.6"',
      '  vite: "^8.4.0"',
      "",
      "minimumReleaseAgeExclude:",
      '  - "@effect/platform-node@4.1.6"',
      "  - effect@4.1.6",
      "  - t3@0.1.13",
      "  - vite@8.4.0",
      "",
      "overrides:",
      '  effect: "4.1.6"',
      '  "@effect/platform-node": "4.1.6"',
      '  "@livestore/common": "0.5.0"',
      "",
    ].join("\n");

    const t3Only = updateRootWorkspaceYaml(yaml, "0.1.14", null);
    assert.ok(t3Only.includes("  - t3@0.1.14\n"));
    assert.ok(t3Only.includes('  effect: "4.1.6"\n'));

    const withEffect = updateRootWorkspaceYaml(yaml, "0.2.0", "4.2.0");
    assert.ok(withEffect.includes('  "@effect/platform-node": "4.2.0"\n'));
    assert.ok(withEffect.includes('  effect: "4.2.0"\n'));
    assert.ok(withEffect.includes('  - "@effect/platform-node@4.2.0"\n'));
    assert.ok(withEffect.includes("  - effect@4.2.0\n"));
    assert.ok(withEffect.includes("  - t3@0.2.0\n"));
    assert.ok(withEffect.includes('  "@livestore/common": "0.5.0"\n'));
    assert.ok(withEffect.includes("  - vite@8.4.0\n"));
  });
});

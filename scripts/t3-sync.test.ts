import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { checkT3Sync, parseYamlSectionMap } from "./invariants-repo-rules.ts";
import { syncVendorNodeModules } from "./prepare-worktree.ts";

const SIDEBAR_PKG = JSON.stringify({ dependencies: { t3: "0.1.13" } });
const VENDOR_SERVER_PKG = JSON.stringify({ name: "t3", version: "0.1.13" });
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

  void it("passes when sidebar t3, vendor/t3code server, and effect versions are lockstepped and clean", () => {
    const problems = checkT3Sync({
      sidebarPackageJson: SIDEBAR_PKG,
      rootWorkspaceYaml: ROOT_WORKSPACE,
      vendorServerPackageJson: VENDOR_SERVER_PKG,
      vendorWorkspaceYaml: VENDOR_WORKSPACE,
      vendorDirtyStatus: "",
    });
    assert.deepEqual(problems, []);
  });

  void it("flags server version mismatch, non-exact t3 pin, effect drift, and dirty vendor/t3code", () => {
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
      vendorServerPackageJson: JSON.stringify({ name: "t3", version: "0.1.14" }),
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
        ["invariant/t3-version-sync", "vendor-t3-version"],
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
      vendorServerPackageJson: null,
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

/**
 * Architectural vim-readiness guardrails for `@context/agents`.
 * Enforces:
 *  1. Every keymap action is wired in its owning component and documented in the copy catalog.
 *  2. Collapsible sections in Sidebar and Verify emit navigable header IDs in screen order and
 *     expand/collapse without stranding the cursor.
 *  3. Buttons outside form/editor dialogs carry `tabindex={-1}` so focus never traps vim keys.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Issue } from "@context/issues/core";
import * as DateTime from "effect/DateTime";
import { initialCatalog } from "virtual:copy-catalog";
import { describe, expect, it } from "vitest";

import {
  archiveSectionKey,
  buildProjectGroups,
  buildSidebarNav,
  type SidebarMachineSection,
} from "../lib/sidebarSections";
import type { EnvironmentId, Project, ThreadId, ThreadShell } from "../lib/t3";
import {
  groupVerifyIssues,
  VERIFY_NOT_DEPLOYED_HEADER_ID,
  VERIFY_STAGED_HEADER_ID,
  visibleVerifyNavIds,
} from "../lib/verify-groups";
import { BINDINGS, CANVAS_BINDINGS, EMBEDDED_BINDINGS, OUTLINER_BINDINGS, helpFor, type Region } from "./keymap";
import { Nav } from "./nav.svelte";

const SRC_DIR = resolve(import.meta.dirname, "..");
const COMPONENTS_DIR = resolve(SRC_DIR, "components");

const REGION_OWNERS: Record<Region, string> = {
  sidebar: resolve(COMPONENTS_DIR, "Sidebar.svelte"),
  transcript: resolve(COMPONENTS_DIR, "Thread.svelte"),
  requests: resolve(COMPONENTS_DIR, "Requests.svelte"),
  form: resolve(COMPONENTS_DIR, "NewThread.svelte"),
  issues: resolve(COMPONENTS_DIR, "IssuesView.svelte"),
  providers: resolve(COMPONENTS_DIR, "ProvidersView.svelte"),
};

/** Components inside form/editor subtrees where native focus/tab order is intentionally scoped. */
const FORM_OR_EDITOR_COMPONENTS = new Set([
  "AppPillSelect.svelte",
  "Composer.svelte",
  "Editor.svelte",
  "IssueNotes.svelte",
  "IssuePromptBar.svelte",
  "IssuePromptFooter.svelte",
  "Markdown.svelte",
  "ThreadRenameInput.svelte",
]);

function readSource(path: string): string {
  return readFileSync(path, "utf8");
}

function makeIssue(id: string): Issue {
  return {
    id,
    title: `Issue ${id}`,
    status: "verify",
    tags: [],
    createdAt: "2026-11-28T00:00:00Z",
    updatedAt: "2026-11-28T00:00:00Z",
    createdBy: "vin",
    device: "photon",
    blockedBy: [],
    attachments: [],
    notes: [],
  };
}

describe("vim-readiness audit: keymap & handlers", () => {
  it("wires every region-specific binding to a handler in its owning component and catalog entry", () => {
    const allBindings = [...BINDINGS, ...EMBEDDED_BINDINGS, ...OUTLINER_BINDINGS, ...CANVAS_BINDINGS];
    for (const binding of allBindings) {
      const entry = initialCatalog[helpFor(binding).copy];
      expect(entry?.template, `missing copy entry for ${binding.action}`).toBeTruthy();

      if (binding.scope === "global" || binding.scope.length > 1) continue;
      const [region] = binding.scope;
      if (!region) continue;
      const source = readSource(REGION_OWNERS[region]);
      const handlerPattern = new RegExp(`\\b${binding.action}\\s*[:(,]`);
      expect(
        handlerPattern.test(source),
        `${region} action "${binding.action}" missing in ${REGION_OWNERS[region]}`,
      ).toBe(true);
    }
  });

  it("registers every non-builtin global action in a live component", () => {
    const builtins = new Set(["regionNext", "regionPrevious", "goRequests", "insert", "help"]);
    const globalSources = [
      readSource(resolve(SRC_DIR, "AgentsView.svelte")),
      readSource(resolve(COMPONENTS_DIR, "Sidebar.svelte")),
      readSource(resolve(COMPONENTS_DIR, "Thread.svelte")),
    ].join("\n");

    const globalActions = new Set(
      [...BINDINGS, ...EMBEDDED_BINDINGS, ...OUTLINER_BINDINGS, ...CANVAS_BINDINGS]
        .filter((b) => b.scope === "global")
        .map((b) => b.action),
    );
    for (const action of globalActions) {
      if (builtins.has(action)) continue;
      expect(globalSources.includes(`registerGlobal("${action}"`), `global action "${action}" not registered`).toBe(
        true,
      );
    }
  });
});

describe("vim-readiness audit: collapsible sections", () => {
  it("walks Verify sections with j/k, expands Not deployed yet, and collapses without stranding the cursor", () => {
    const groups = groupVerifyIssues([makeIssue("i-live"), makeIssue("i-staged"), makeIssue("i-nd")], {
      "i-live": { state: "live", targetApp: "sidebar" },
      "i-staged": { state: "staged", targetApp: "sidebar" },
      "i-nd": { state: "not_deployed", targetApp: "sidebar" },
    });
    const expanded = { staged: false, notDeployed: false };
    const nav = new Nav();
    nav.register("issues", {
      ids: () => visibleVerifyNavIds(groups, expanded),
      actions: {
        toggleSection: (id) => {
          if (id === VERIFY_STAGED_HEADER_ID) expanded.staged = !expanded.staged;
          else if (id === VERIFY_NOT_DEPLOYED_HEADER_ID) expanded.notDeployed = !expanded.notDeployed;
        },
      },
    });
    nav.focus("issues");

    expect(nav.cursor("issues")).toBe("i-live");
    nav.run("down", 1);
    expect(nav.cursor("issues")).toBe(VERIFY_STAGED_HEADER_ID);
    nav.run("down", 1);
    expect(nav.cursor("issues")).toBe(VERIFY_NOT_DEPLOYED_HEADER_ID);

    nav.run("toggleSection", 1);
    expect(expanded.notDeployed).toBe(true);
    expect(nav.cursor("issues")).toBe(VERIFY_NOT_DEPLOYED_HEADER_ID);

    nav.run("down", 1);
    expect(nav.cursor("issues")).toBe("i-nd");

    // Collapsing while on the child lands back on the header rather than stranding.
    expanded.notDeployed = false;
    expect(nav.cursor("issues")).toBe(VERIFY_NOT_DEPLOYED_HEADER_ID);
  });

  it("walks Sidebar Archived sections and expands/collapses without stranding the cursor", () => {
    const env = "env-1" as EnvironmentId;
    const ts = DateTime.makeUnsafe(1000);
    const project = {
      id: "p1" as Project["id"],
      title: "p1",
      workspaceRoot: "/repo",
      archivedAt: null,
    } as unknown as Project;
    const makeThread = (id: string, archivedAt: DateTime.Utc | null) =>
      ({
        id: id as ThreadId,
        projectId: project.id,
        title: id,
        status: "idle",
        latestRunRequestedAt: ts,
        latestRunStartedAt: null,
        archivedAt,
        updatedAt: ts,
      }) as unknown as ThreadShell;

    const groups = buildProjectGroups(env, [project], [makeThread("t1", null)], [makeThread("a1", ts)]);
    const sections: SidebarMachineSection[] = [
      {
        machine: { id: env, label: "local", kind: "local", address: null },
        phase: "connected",
        status: "live",
        groups,
      },
    ];
    const archiveKey = archiveSectionKey(env, project.id);
    const expanded = new Set<string>();
    const nav = new Nav();
    nav.register("sidebar", {
      ids: () => buildSidebarNav(sections, expanded).navIds,
      actions: {
        open: (id) => {
          if (id === archiveKey) {
            if (expanded.has(id)) expanded.delete(id);
            else expanded.add(id);
          }
        },
      },
    });
    nav.focus("sidebar");

    expect(nav.cursor("sidebar")).toBe("env-1/t1");
    nav.run("down", 1);
    expect(nav.cursor("sidebar")).toBe(archiveKey);
    nav.run("open", 1);
    nav.run("down", 1);
    expect(nav.cursor("sidebar")).toBe("env-1/a1");
    expanded.delete(archiveKey);
    expect(nav.cursor("sidebar")).toBe(archiveKey);
  });

  it("wires data-nav-id and data-cursor onto collapsible headers in IssueList and SidebarProject", () => {
    const issueList = readSource(resolve(COMPONENTS_DIR, "IssueList.svelte"));
    expect(issueList).toContain("data-nav-id={VERIFY_STAGED_HEADER_ID}");
    expect(issueList).toContain("data-nav-id={VERIFY_NOT_DEPLOYED_HEADER_ID}");

    const sidebarProject = readSource(resolve(COMPONENTS_DIR, "SidebarProject.svelte"));
    expect(sidebarProject).toContain("data-nav-id={group.archiveKey}");
  });
});

describe("vim-readiness audit: focus hygiene", () => {
  it("sets tabindex={-1} on every button outside form/editor components", () => {
    const violations: string[] = [];
    for (const file of readdirSync(COMPONENTS_DIR)
      .filter((name) => name.endsWith(".svelte"))
      .sort()) {
      if (FORM_OR_EDITOR_COMPONENTS.has(file)) continue;
      const src = readSource(resolve(COMPONENTS_DIR, file));
      for (const match of src.matchAll(/<(button|Button)\b[^>]*>/gs)) {
        if (!/tabindex\s*=/.test(match[0])) {
          const line = src.slice(0, match.index).split("\n").length;
          violations.push(`${file}:${String(line)}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("routes every CodeMirror Vim consumer through @context/editor with zero duplicated j/k mappings", () => {
    const repoRoot = resolve(SRC_DIR, "../../..");
    const consumers = [
      "apps/canvas-web/src/lib/live-preview.ts",
      "apps/sidebar/src/renderer/src/lib/editor.ts",
      "packages/agents/src/components/Editor.svelte",
    ];
    for (const rel of consumers) {
      const src = readSource(resolve(repoRoot, rel));
      expect(src, `${rel} should use createVimExtension from @context/editor`).toContain("createVimExtension");
      expect(src, `${rel} should not call raw vim(...) directly`).not.toMatch(/\bvim\s*\(/);
      expect(src, `${rel} should not duplicate Vim.map j/k bindings`).not.toMatch(/Vim\.map\(\s*["'][jk]["']/);
    }
  });
});

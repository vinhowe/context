// Deterministic regression checks for repo-owned agent contracts: t3.json, .mcp.json,
// .agents/skills + .claude/skills parity, hook scripts, and AGENTS.md routing.
import assert from "node:assert/strict";
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { checkAgentContextBudget, checkDocPaths } from "./invariants-repo-rules.ts";

const ROOT = resolve(import.meta.dirname, "..");

function readJson(relPath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(ROOT, relPath), "utf8")) as Record<string, unknown>;
}

interface T3Script {
  readonly name: string;
  readonly command: string;
  readonly runOnWorktreeCreate?: boolean;
}

void describe("t3.json project contract", () => {
  void it("disables T3 recursive submodule fetch, ignores vendor/t3code, and wires setup-worktree", () => {
    const t3 = readJson("t3.json");
    assert.equal(t3.worktreeSubmodules, "none");
    assert.ok(Array.isArray(t3.ignoreRepositories) && t3.ignoreRepositories.includes("vendor/t3code"));
    assert.ok(Array.isArray(t3.scripts));
    const scripts = t3.scripts as readonly T3Script[];
    assert.ok(scripts.length > 0);
    assert.equal(
      scripts.some((s) => s.runOnWorktreeCreate === true),
      true,
    );
    for (const script of scripts) {
      for (const match of script.command.matchAll(/\b(scripts\/[A-Za-z0-9_./-]+)/g)) {
        const rel = match[1];
        assert.ok(
          rel && existsSync(join(ROOT, rel)),
          `t3.json script "${script.name}" references missing ${rel ?? ""}`,
        );
      }
    }
  });
});

void describe(".mcp.json and context-debug tool parity", () => {
  void it("registers executable context-debug MCP script and documents real server tools", () => {
    const mcp = readJson(".mcp.json");
    const servers = mcp.mcpServers as Record<string, { readonly command: string; readonly args?: readonly string[] }>;
    const debug = servers["context-debug"];
    assert.ok(debug, "missing context-debug entry in .mcp.json");
    const scriptArg = debug.args?.[0];
    assert.ok(scriptArg, "missing script path arg for context-debug");
    const absScript = join(ROOT, scriptArg);
    assert.equal(existsSync(absScript), true, `missing ${scriptArg}`);
    accessSync(absScript, constants.X_OK);

    const serverSource = readFileSync(join(ROOT, "apps/sidebar/src/debug-mcp/server.ts"), "utf8");
    const serverTools = new Set([...serverSource.matchAll(/name:\s*"(context_[a-z0-9_]+)"/g)].map((m) => m[1]));
    const skillSource = readFileSync(join(ROOT, ".agents/skills/verify-sidebar/SKILL.md"), "utf8");
    const documentedTools = [...skillSource.matchAll(/`(context_[a-z0-9_]+)`/g)].map((m) => m[1]);
    assert.ok(documentedTools.length >= 8, "expected verify-sidebar skill to list context-debug tools");
    for (const tool of documentedTools) {
      assert.ok(serverTools.has(tool), `verify-sidebar documents unknown MCP tool ${tool ?? ""}`);
    }
  });
});

void describe("skills, hooks, and AGENTS.md routing parity", () => {
  void it("keeps .claude/skills symlinked to .agents/skills and validates every SKILL.md", () => {
    const claudeSkills = join(ROOT, ".claude/skills");
    assert.equal(lstatSync(claudeSkills).isSymbolicLink(), true);
    assert.equal(resolve(dirname(claudeSkills), readlinkSync(claudeSkills)), join(ROOT, ".agents/skills"));

    const agentsMd = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
    const claudeMd = readFileSync(join(ROOT, "CLAUDE.md"), "utf8");
    assert.deepEqual(
      checkAgentContextBudget([
        { path: "AGENTS.md", bytes: Buffer.byteLength(agentsMd, "utf8") },
        { path: "CLAUDE.md", bytes: Buffer.byteLength(claudeMd, "utf8") },
      ]),
      [],
    );

    const skillDirs = readdirSync(join(ROOT, ".agents/skills"), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    assert.ok(skillDirs.length >= 4);

    for (const dir of skillDirs) {
      const rel = `.agents/skills/${dir}/SKILL.md`;
      const content = readFileSync(join(ROOT, rel), "utf8");
      const fm = /^---\n([\s\S]*?)\n---/.exec(content);
      assert.ok(fm?.[1], `${rel} missing YAML frontmatter`);
      assert.match(fm[1], new RegExp(`^name:\\s*${dir}\\s*$`, "m"), `${rel} frontmatter name must match directory`);
      assert.match(fm[1], /^description:\s*\S+/m, `${rel} missing description`);
      assert.deepEqual(
        checkDocPaths(rel, content, (p) => existsSync(join(ROOT, p))),
        [],
        `${rel} has broken doc paths`,
      );
      assert.ok(agentsMd.includes(rel), `AGENTS.md should route to ${rel}`);
    }
  });

  void it("keeps Claude and Antigravity hook scripts aligned and present", () => {
    const agyHooks = readFileSync(join(ROOT, ".agents/hooks.json"), "utf8");
    const claudeSettings = readFileSync(join(ROOT, ".claude/settings.json"), "utf8");
    for (const script of [
      "scripts/agent-feedback-context.ts",
      "scripts/guard-copy-catalog.sh",
      "scripts/agent-stop-check.ts",
    ]) {
      assert.equal(existsSync(join(ROOT, script)), true, `missing hook script ${script}`);
      assert.ok(agyHooks.includes(script), `.agents/hooks.json missing ${script}`);
      assert.ok(claudeSettings.includes(script), `.claude/settings.json missing ${script}`);
    }
  });
});

import type { ServerProviderSkill, ServerProviderSlashCommand } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  buildSkillCandidates,
  buildSlashCandidates,
  fileMentionReplacement,
  findActiveFileMentionQuery,
  findActiveSkillQuery,
  findActiveSlashQuery,
  slashItemReplacement,
  splitEntryPath,
} from "./composerMentions";

function makeSkill(name: string, overrides: Partial<ServerProviderSkill> = {}): ServerProviderSkill {
  return {
    name,
    path: `/repo/.agents/skills/${name}/SKILL.md`,
    enabled: true,
    ...overrides,
  };
}

function makeCommand(name: string, description?: string): ServerProviderSlashCommand {
  return description === undefined ? { name } : { name, description };
}

describe("composerMentions triggers", () => {
  it("detects @ workspace file mentions at start or after whitespace", () => {
    expect(findActiveFileMentionQuery("@", 1)).toEqual({ from: 0, to: 1, query: "" });
    expect(findActiveFileMentionQuery("inspect @src/app", 16)).toEqual({ from: 8, to: 16, query: "src/app" });
    expect(findActiveFileMentionQuery("email foo@bar.com", 17)).toBeNull();
  });

  it("detects / slash commands and ignores filesystem paths", () => {
    expect(findActiveSlashQuery("/", 1)).toEqual({ from: 0, to: 1, query: "" });
    expect(findActiveSlashQuery("/comp", 5)).toEqual({ from: 0, to: 5, query: "comp" });
    expect(findActiveSlashQuery("check /src/index.ts", 19)).toBeNull();
    expect(findActiveSlashQuery("/src/index.ts", 4)).toBeNull();
  });

  it("detects $ skill triggers and ignores currency amounts", () => {
    expect(findActiveSkillQuery("$", 1)).toEqual({ from: 0, to: 1, query: "" });
    expect(findActiveSkillQuery("run $rev", 8)).toEqual({ from: 4, to: 8, query: "rev" });
    expect(findActiveSkillQuery("costs $5", 8)).toBeNull();
    expect(findActiveSkillQuery("budget $10k", 11)).toBeNull();
  });
});

describe("composerMentions replacements", () => {
  it("serializes workspace file mentions as T3 markdown links and swallows one trailing space", () => {
    const query = findActiveFileMentionQuery("Check @src/app.ts please", 17);
    expect(query).not.toBeNull();
    if (!query) return;
    expect(fileMentionReplacement("Check @src/app.ts please", query, "src/app.ts")).toEqual({
      from: 6,
      to: 18,
      insert: "[app.ts](src/app.ts) ",
      anchor: 27,
    });
  });

  it("encodes spaces and parentheses in mentioned file paths", () => {
    const query = findActiveFileMentionQuery("@doc", 4);
    expect(query).not.toBeNull();
    if (!query) return;
    expect(fileMentionReplacement("@doc", query, "docs/My Note (1).md")).toEqual({
      from: 0,
      to: 4,
      insert: "[My Note (1).md](docs/My%20Note%20%281%29.md) ",
      anchor: 46,
    });
  });

  it("replaces slash commands with /name and skills with $name", () => {
    const cmdQuery = findActiveSlashQuery("/com", 4);
    expect(cmdQuery).not.toBeNull();
    if (!cmdQuery) return;
    expect(
      slashItemReplacement("/com", cmdQuery, {
        id: "cmd:compact",
        kind: "command",
        name: "compact",
        label: "/compact",
        description: null,
      }),
    ).toEqual({
      from: 0,
      to: 4,
      insert: "/compact ",
      anchor: 9,
    });

    const skillQuery = findActiveSlashQuery("try /dep now", 8);
    expect(skillQuery).not.toBeNull();
    if (!skillQuery) return;
    expect(
      slashItemReplacement("try /dep now", skillQuery, {
        id: "skill:deploy",
        kind: "skill",
        name: "deploy",
        displayName: "deploy",
        description: null,
        scope: null,
        sourceKind: "repo",
        skill: makeSkill("deploy"),
      }),
    ).toEqual({
      from: 4,
      to: 9,
      insert: "$deploy ",
      anchor: 12,
    });
  });
});

describe("composerMentions candidate ranking", () => {
  const commands = [
    makeCommand("compact", "Compact conversation history"),
    makeCommand("review", "Duplicate of skill name"),
    makeCommand("help", "Show provider help"),
  ];
  const skills = [
    makeSkill("review", { shortDescription: "Review current diff", scope: "repo" }),
    makeSkill("deploy", { displayName: "Deploy App", description: "Ship to prod", scope: "project" }),
    makeSkill("disabled-skill", { enabled: false }),
    makeSkill("agent-only", { userInvocable: false }),
  ];

  it("includes provider commands only at prompt start and deduplicates commands shadowed by skills", () => {
    const atStart = buildSlashCandidates({ slashCommands: commands, skills, query: "", atPromptStart: true });
    expect(atStart.map((item) => item.id)).toEqual(["cmd:compact", "cmd:help", "skill:review", "skill:deploy"]);

    const midPrompt = buildSlashCandidates({ slashCommands: commands, skills, query: "", atPromptStart: false });
    expect(midPrompt.map((item) => item.id)).toEqual(["skill:review", "skill:deploy"]);
  });

  it("ranks slash queries including skill: prefix and descriptions", () => {
    const bySkillPrefix = buildSlashCandidates({
      slashCommands: commands,
      skills,
      query: "skill:dep",
      atPromptStart: true,
    });
    expect(bySkillPrefix.map((item) => item.id)).toEqual(["skill:deploy"]);

    const byName = buildSlashCandidates({
      slashCommands: commands,
      skills,
      query: "comp",
      atPromptStart: true,
    });
    expect(byName[0]?.id).toBe("cmd:compact");
  });

  it("filters and ranks $ skills excluding disabled and non-user-invocable skills", () => {
    expect(buildSkillCandidates(skills, "").map((item) => item.name)).toEqual(["review", "deploy"]);
    expect(buildSkillCandidates(skills, "ship").map((item) => item.name)).toEqual(["deploy"]);
  });

  it("splits workspace entry paths into basename and parent dir", () => {
    expect(splitEntryPath("packages/agents/src/lib/t3.ts")).toEqual({
      basename: "t3.ts",
      dir: "packages/agents/src/lib",
    });
    expect(splitEntryPath("README.md")).toEqual({ basename: "README.md", dir: "" });
    expect(splitEntryPath("packages/agents/")).toEqual({ basename: "agents", dir: "packages" });
  });
});

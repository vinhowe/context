/**
 * Pure helpers for composer `@` workspace file/folder mentions, `/` provider slash commands,
 * and `/` + `$` provider skills autocomplete, matching upstream T3 Code triggers and insertion format.
 */
import {
  dedupeProviderSkillsByName,
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  isProviderSkillUserInvocable,
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@t3tools/client-runtime/providerSkills";
import type { ServerProviderSkill, ServerProviderSlashCommand } from "@t3tools/contracts";
import { detectComposerTrigger, serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { insertRankedSearchResult, normalizeSearchQuery, scoreQueryMatch } from "@t3tools/shared/searchRanking";

import type { ActiveCursorQuery } from "./editorPopup.svelte";
import type { TextEdit } from "./issueAttachments";

export type SlashMenuItem =
  | {
      readonly id: string;
      readonly kind: "command";
      readonly name: string;
      readonly label: string;
      readonly description: string | null;
    }
  | {
      readonly id: string;
      readonly kind: "skill";
      readonly name: string;
      readonly displayName: string;
      readonly description: string | null;
      readonly scope: string | null;
      readonly sourceKind: ProviderSkillSourceKind;
      readonly skill: ServerProviderSkill;
    };

export interface SplitEntryPath {
  readonly basename: string;
  readonly dir: string;
}

const MAX_SLASH_CANDIDATES = 40;

/** Split a workspace-relative path into its normalized basename and parent directory. */
export function splitEntryPath(entryPath: string): SplitEntryPath {
  const normalized = entryPath.replaceAll("\\", "/").replace(/\/+$/, "");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash < 0) return { basename: normalized.normalize("NFC"), dir: "" };
  return {
    basename: normalized.slice(lastSlash + 1).normalize("NFC"),
    dir: normalized.slice(0, lastSlash).normalize("NFC"),
  };
}

/** Detect an active `@` workspace file/folder mention trigger ending at cursor `head`. */
export function findActiveFileMentionQuery(text: string, head: number): ActiveCursorQuery | null {
  const trigger = detectComposerTrigger(text, head);
  if (trigger?.kind !== "path") return null;
  return { from: trigger.rangeStart, to: trigger.rangeEnd, query: trigger.query };
}

/** Detect an active `/` slash-command trigger ending at cursor `head` (ignoring path words like `/src/a.ts`). */
export function findActiveSlashQuery(text: string, head: number): ActiveCursorQuery | null {
  const trigger = detectComposerTrigger(text, head);
  if (trigger?.kind !== "slash-command") return null;
  return { from: trigger.rangeStart, to: trigger.rangeEnd, query: trigger.query };
}

/** Detect an active `$` skill trigger ending at cursor `head` (ignoring currency amounts like `$5`). */
export function findActiveSkillQuery(text: string, head: number): ActiveCursorQuery | null {
  const trigger = detectComposerTrigger(text, head);
  if (trigger?.kind !== "skill") return null;
  return { from: trigger.rangeStart, to: trigger.rangeEnd, query: trigger.query };
}

function buildTrailingSpaceEdit(doc: string, query: ActiveCursorQuery, token: string): TextEdit {
  const replacement = `${token} `;
  const to = doc.charAt(query.to) === " " ? query.to + 1 : query.to;
  return { from: query.from, to, insert: replacement, anchor: query.from + replacement.length };
}

/** Replacement edit when picking a workspace file or folder from the `@` mention popup. */
export function fileMentionReplacement(doc: string, query: ActiveCursorQuery, entryPath: string): TextEdit {
  return buildTrailingSpaceEdit(doc, query, serializeComposerFileLink(entryPath));
}

/** Replacement edit when picking a provider slash command or skill from the `/` or `$` popup. */
export function slashItemReplacement(doc: string, query: ActiveCursorQuery, item: SlashMenuItem): TextEdit {
  const token = item.kind === "command" ? `/${item.name}` : `$${item.name}`;
  return buildTrailingSpaceEdit(doc, query, token);
}

function minScore(scores: readonly (number | null)[]): number | null {
  let best: number | null = null;
  for (const score of scores) {
    if (score !== null && (best === null || score < best)) best = score;
  }
  return best;
}

function scoreSkill(skill: ServerProviderSkill, query: string): number | null {
  const fields: Parameters<typeof scoreQueryMatch>[0][] = [
    {
      value: skill.name.toLowerCase(),
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ["-", "_", "/"],
    },
    {
      value: formatProviderSkillDisplayName(skill).toLowerCase(),
      query,
      exactBase: 1,
      prefixBase: 3,
      boundaryBase: 5,
      includesBase: 7,
      fuzzyBase: 110,
    },
    {
      value: skill.shortDescription?.toLowerCase() ?? "",
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    },
    {
      value: skill.description?.toLowerCase() ?? "",
      query,
      exactBase: 30,
      prefixBase: 32,
      boundaryBase: 34,
      includesBase: 36,
    },
    {
      value: skill.scope?.toLowerCase() ?? "",
      query,
      exactBase: 40,
      prefixBase: 42,
      boundaryBase: 42,
      includesBase: 44,
    },
  ];
  return minScore(fields.map(scoreQueryMatch));
}

function scoreSlashItem(item: SlashMenuItem, query: string): number | null {
  if (item.kind === "skill") {
    if (query === "skill") return 0;
    const skillQuery = query.startsWith("skill:") ? query.slice("skill:".length) : query;
    const skillScore = skillQuery ? scoreSkill(item.skill, skillQuery) : 0;
    if (skillScore !== null) return skillScore;
    return "skill".startsWith(query) ? Number.MAX_SAFE_INTEGER : null;
  }
  const nameScore = scoreQueryMatch({
    value: item.name.toLowerCase(),
    query,
    exactBase: 0,
    prefixBase: 2,
    boundaryBase: 4,
    includesBase: 6,
    fuzzyBase: 100,
    boundaryMarkers: ["-", "_", "/"],
  });
  const descScore = item.description
    ? scoreQueryMatch({
        value: item.description.toLowerCase(),
        query,
        exactBase: 20,
        prefixBase: 22,
        boundaryBase: 24,
        includesBase: 26,
      })
    : null;
  if (nameScore === null) return descScore;
  return descScore === null ? nameScore : Math.min(nameScore, descScore);
}

function toSkillItem(skill: ServerProviderSkill): SlashMenuItem {
  return {
    id: `skill:${skill.name}`,
    kind: "skill",
    name: skill.name,
    displayName: formatProviderSkillDisplayName(skill),
    description: skill.shortDescription ?? skill.description ?? null,
    scope: skill.scope ?? null,
    sourceKind: resolveProviderSkillSourceKind(skill),
    skill,
  };
}

function toCommandItem(command: ServerProviderSlashCommand): SlashMenuItem {
  return {
    id: `cmd:${command.name}`,
    kind: "command",
    name: command.name,
    label: `/${command.name}`,
    description: command.description ?? command.input?.hint ?? null,
  };
}

/** Build and rank `/` slash-command and skill candidates (provider slash commands only at prompt start). */
export function buildSlashCandidates(input: {
  readonly slashCommands: readonly ServerProviderSlashCommand[];
  readonly skills: readonly ServerProviderSkill[];
  readonly query: string;
  readonly atPromptStart: boolean;
}): readonly SlashMenuItem[] {
  const visibleSkills = getProviderSkillsForSlashMenu(input.skills, true);
  const visibleCommands = input.atPromptStart
    ? getProviderSlashCommandsForSlashMenu(input.slashCommands, visibleSkills)
    : [];
  const allItems: SlashMenuItem[] = [...visibleCommands.map(toCommandItem), ...visibleSkills.map(toSkillItem)];
  const normalizedQuery = normalizeSearchQuery(input.query, { trimLeadingPattern: /^\/+/ });
  if (!normalizedQuery) return allItems.slice(0, MAX_SLASH_CANDIDATES);

  const ranked: { readonly item: SlashMenuItem; readonly score: number; readonly tieBreaker: string }[] = [];
  for (const item of allItems) {
    const score = scoreSlashItem(item, normalizedQuery);
    if (score === null) continue;
    const tieBreaker = item.kind === "command" ? `0\u0000${item.name}` : `1\u0000${item.name}`;
    insertRankedSearchResult(ranked, { item, score, tieBreaker }, MAX_SLASH_CANDIDATES);
  }
  return ranked.map((entry) => entry.item);
}

/** Build and rank `$` skill candidates (user-invocable, deduplicated by name). */
export function buildSkillCandidates(skills: readonly ServerProviderSkill[], query: string): readonly SlashMenuItem[] {
  const visibleSkills = dedupeProviderSkillsByName(skills.filter(isProviderSkillUserInvocable));
  const normalizedQuery = normalizeSearchQuery(query, { trimLeadingPattern: /^\p{Sc}+/u });
  if (!normalizedQuery) return visibleSkills.slice(0, MAX_SLASH_CANDIDATES).map(toSkillItem);

  const ranked: { readonly item: SlashMenuItem; readonly score: number; readonly tieBreaker: string }[] = [];
  for (const skill of visibleSkills) {
    const score = scoreSkill(skill, normalizedQuery);
    if (score === null) continue;
    const tieBreaker = `${formatProviderSkillDisplayName(skill).toLowerCase()}\u0000${skill.name}`;
    insertRankedSearchResult(ranked, { item: toSkillItem(skill), score, tieBreaker }, MAX_SLASH_CANDIDATES);
  }
  return ranked.map((entry) => entry.item);
}

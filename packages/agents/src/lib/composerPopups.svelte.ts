/**
 * Reactive Svelte 5 popup controllers for `@` workspace file/folder mentions,
 * `/` provider slash commands & skills, and `$` skills in `Composer.svelte`.
 */
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  createProviderWorkspaceSnapshotRefreshAtomFamily,
  isProviderWorkspaceSnapshotScanning,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentId, ProjectEntry, ServerProvider } from "@t3tools/contracts";

import { read } from "./atoms.svelte";
import {
  buildSkillCandidates,
  buildSlashCandidates,
  fileMentionReplacement,
  findActiveFileMentionQuery,
  findActiveSkillQuery,
  findActiveSlashQuery,
  slashItemReplacement,
  type SlashMenuItem,
} from "./composerMentions";
import { EditorPopupController } from "./editorPopup.svelte";
import type { TextEdit } from "./issueAttachments";
import { server } from "./t3";
import { searchWorkspaceEntries } from "./t3Projects";

const FILE_SEARCH_LIMIT = 20;
const FILE_SEARCH_DEBOUNCE_MS = 90;
const POPUP_SIZE = { width: 360, maxHeight: 260 } as const;

const providerWorkspaceRefresh = createProviderWorkspaceSnapshotRefreshAtomFamily({
  providers: server.providersValueAtom,
  refreshProviders: server.refreshProviders,
});

export interface ComposerMentionPopupsOptions {
  readonly getEnvironmentId: () => EnvironmentId;
  readonly getWorkspaceRoot: () => string | null;
  readonly getProvider: () => ServerProvider | undefined;
  readonly getView: () => EditorView | undefined;
  readonly getWrap: () => HTMLElement | undefined;
  readonly applyEdit: (edit: TextEdit) => void;
}

export interface ComposerMentionPopups {
  readonly files: EditorPopupController<ProjectEntry>;
  readonly slash: EditorPopupController<SlashMenuItem>;
  readonly skills: EditorPopupController<SlashMenuItem>;
  readonly extensions: readonly Extension[];
  readonly filesLoading: boolean;
  readonly slashLoading: boolean;
  syncFileQuery(rawQuery: string): void;
  dispose(): void;
}

function isProviderScanning(opts: ComposerMentionPopupsOptions): boolean {
  const provider = opts.getProvider();
  const cwd = opts.getWorkspaceRoot();
  if (!provider || !cwd) return false;
  const state = read(
    providerWorkspaceRefresh({
      environmentId: opts.getEnvironmentId(),
      instanceId: provider.instanceId,
      cwd,
    }),
  );
  return isProviderWorkspaceSnapshotScanning(state);
}

function createFileMentionController(opts: ComposerMentionPopupsOptions) {
  let debouncedQuery = $state("");
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let lastEntries: readonly ProjectEntry[] = [];
  let lastScopeKey = "";

  const clearTimer = (): void => {
    if (debounceTimer === undefined) return;
    clearTimeout(debounceTimer);
    debounceTimer = undefined;
  };

  const searchState = () => {
    const cwd = opts.getWorkspaceRoot();
    if (!cwd) return { status: "ready" as const, entries: [] as readonly ProjectEntry[] };
    const envId = opts.getEnvironmentId();
    const scopeKey = `${envId}:${cwd}`;
    if (scopeKey !== lastScopeKey) {
      lastScopeKey = scopeKey;
      lastEntries = [];
    }
    const result = searchWorkspaceEntries(envId, cwd, debouncedQuery, FILE_SEARCH_LIMIT);
    if (result.status === "ready") lastEntries = result.entries;
    return { status: result.status, entries: result.status === "loading" ? lastEntries : result.entries };
  };

  const popup = new EditorPopupController<ProjectEntry>({
    finder: findActiveFileMentionQuery,
    getView: opts.getView,
    getWrap: opts.getWrap,
    isEnabled: () => opts.getWorkspaceRoot() !== null,
    showWhenEmpty: () => opts.getWorkspaceRoot() !== null,
    getCandidates: () => searchState().entries,
    onPick: (entry, active, doc) => opts.applyEdit(fileMentionReplacement(doc, active, entry.path)),
    aboveDefault: true,
    size: POPUP_SIZE,
  });

  const syncQuery = (rawQuery: string): void => {
    const next = rawQuery.trim();
    clearTimer();
    if (next === debouncedQuery) return;
    if (next === "") {
      debouncedQuery = "";
      return;
    }
    debounceTimer = setTimeout(() => {
      debouncedQuery = next;
      debounceTimer = undefined;
    }, FILE_SEARCH_DEBOUNCE_MS);
  };

  const isLoading = (): boolean => {
    const active = popup.active;
    if (!active) return false;
    return active.query.trim() !== debouncedQuery || searchState().status === "loading";
  };

  return { popup, syncQuery, isLoading, dispose: clearTimer };
}

function createSlashController(opts: ComposerMentionPopupsOptions): EditorPopupController<SlashMenuItem> {
  return new EditorPopupController<SlashMenuItem>({
    finder: findActiveSlashQuery,
    getView: opts.getView,
    getWrap: opts.getWrap,
    isEnabled: () => opts.getProvider() !== undefined,
    showWhenEmpty: (active) =>
      opts.getProvider() !== undefined && (isProviderScanning(opts) || active.query.trim().length > 0),
    getCandidates: (query, active) => {
      const provider = opts.getProvider();
      if (!provider) return [];
      const cwd = opts.getWorkspaceRoot();
      isProviderScanning(opts);
      return buildSlashCandidates({
        slashCommands: resolveProviderSlashCommandsForCwd(provider, cwd),
        skills: resolveProviderSkillsForCwd(provider, cwd),
        query,
        atPromptStart: active.from === 0,
      });
    },
    onPick: (item, active, doc) => opts.applyEdit(slashItemReplacement(doc, active, item)),
    aboveDefault: true,
    size: POPUP_SIZE,
  });
}

function createSkillController(opts: ComposerMentionPopupsOptions): EditorPopupController<SlashMenuItem> {
  return new EditorPopupController<SlashMenuItem>({
    finder: findActiveSkillQuery,
    getView: opts.getView,
    getWrap: opts.getWrap,
    isEnabled: () => opts.getProvider() !== undefined,
    showWhenEmpty: (active) =>
      opts.getProvider() !== undefined && (isProviderScanning(opts) || active.query.trim().length > 0),
    getCandidates: (query) => {
      const provider = opts.getProvider();
      if (!provider) return [];
      const cwd = opts.getWorkspaceRoot();
      isProviderScanning(opts);
      return buildSkillCandidates(resolveProviderSkillsForCwd(provider, cwd), query);
    },
    onPick: (item, active, doc) => opts.applyEdit(slashItemReplacement(doc, active, item)),
    aboveDefault: true,
    size: POPUP_SIZE,
  });
}

export function createComposerMentionPopups(opts: ComposerMentionPopupsOptions): ComposerMentionPopups {
  const fileState = createFileMentionController(opts);
  const slash = createSlashController(opts);
  const skills = createSkillController(opts);
  return {
    files: fileState.popup,
    slash,
    skills,
    extensions: [fileState.popup.extension, slash.extension, skills.extension],
    get filesLoading() {
      return fileState.isLoading();
    },
    get slashLoading() {
      if (!slash.active && !skills.active) return false;
      return isProviderScanning(opts);
    },
    syncFileQuery: fileState.syncQuery,
    dispose: fileState.dispose,
  };
}

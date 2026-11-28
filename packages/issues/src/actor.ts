// Detect the active actor (human user or uniquely identified agent/subagent) and transcript provenance.
import { userInfo } from "node:os";
import { join } from "node:path";

export interface ActorProvenance {
  readonly actor: string;
  readonly session?: string;
  readonly transcript?: string;
}

const shortId = (id: string): string => id.slice(0, 8);
const clean = (v: string | undefined): string | undefined => {
  const s = v?.trim();
  return s && s.length > 0 ? s : undefined;
};

function antigravityTranscript(env: NodeJS.ProcessEnv, convId: string | undefined): string | undefined {
  const appData = clean(env.ANTIGRAVITY_APP_DATA_DIR);
  if (!appData || !convId) return undefined;
  return join(appData, "brain", convId, ".system_generated", "logs", "transcript.jsonl");
}

function withId(prefix: string, id: string | undefined, transcript?: string): ActorProvenance {
  return {
    actor: id ? `${prefix}:${shortId(id)}` : prefix,
    ...(id ? { session: id } : {}),
    ...(transcript ? { transcript } : {}),
  };
}

function detectAntigravity(env: NodeJS.ProcessEnv): ActorProvenance | null {
  const conv = clean(env.ANTIGRAVITY_CONVERSATION_ID);
  if (!conv && !clean(env.ANTIGRAVITY_AGENT)) return null;
  return withId("antigravity", conv, antigravityTranscript(env, conv));
}

function detectClaude(env: NodeJS.ProcessEnv): ActorProvenance | null {
  const sid = clean(env.CLAUDE_SESSION_ID);
  if (!sid && !clean(env.CLAUDECODE)) return null;
  return withId("claude", sid);
}

function detectCodex(env: NodeJS.ProcessEnv): ActorProvenance | null {
  const tid = clean(env.CODEX_THREAD_ID) ?? clean(env.CODEX_SESSION_ID);
  if (!tid && !clean(env.CODEX_SANDBOX)) return null;
  return withId("codex", tid);
}

function detectRuntime(env: NodeJS.ProcessEnv): ActorProvenance | null {
  const t3 = clean(env.T3_THREAD_ID);
  return detectAntigravity(env) ?? detectClaude(env) ?? detectCodex(env) ?? (t3 ? withId("t3", t3) : null);
}

/** Resolve actor identity + optional session/transcript provenance from environment variables. */
export function detectActor(env: NodeJS.ProcessEnv = process.env): ActorProvenance {
  const base = detectRuntime(env) ?? { actor: userInfo().username };
  const actor = (clean(env.CONTEXT_ACTOR) ?? base.actor).slice(0, 64);
  const session = clean(env.CONTEXT_SESSION_ID) ?? base.session;
  const transcript = clean(env.CONTEXT_TRANSCRIPT) ?? base.transcript;
  return { actor, ...(session ? { session } : {}), ...(transcript ? { transcript } : {}) };
}

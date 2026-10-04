// Gates: the reason-tap layer at friction points (opening Twitter, etc). Dumb actuators
// (iOS Shortcuts, browser extensions) POST events here and fetch compiled config; all the
// intelligence — which form the gate takes this week, what message to show, where rows
// land — lives server-side. Two vault notes back it, both trivial-lens (fenced JSON,
// everything outside the fence preserved byte-for-byte):
//
//   gates/playbook.md          — the gate roster + rotation policy (editable prose + JSON)
//   evidence/<warrant>.md      — one note per warrant, accumulating episode rows
//
// An episode is open (warrant + pre state) then closed (post state); "did it help" is the
// COMPUTED delta post-pre, never a question. Open/close correlation state lives in
// .data/gate-episodes.json — it's correlation, not truth; the notes are the truth.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { config, todayStr } from "./config.js";
import { recordSelfWrite } from "./self-writes.js";
import { relative } from "node:path";
import { capture } from "./narrow.js";

const FENCE = /```json\s*\n([\s\S]*?)\n```/;

export interface GateDef {
  id: string; // "twitter"
  label: string; // "Twitter/X"
  warrants: string[]; // menu shown at the gate
  substitute: string; // the precompiled plan, per gate for now
  forms: string[]; // rotation roster, e.g. ["baseline","substitute-first","hold-5s","delta-history"]
  force_form?: string | null; // set = pin this form (no rotation); clear to rotate weekly
  durations?: number[]; // time-bound menu at the gate, minutes (plus an "open" escape)
  match?: string[]; // hostname suffixes the browser gates (e.g. ["youtube.com"]); twitter has a builtin fallback
}

interface Checkin {
  ts: string;
  state: number; // 1-5 tap at the check-in
  more: number; // minutes re-upped (0 = left at this check-in)
}

interface EvidenceRow {
  ts: string;
  gate: string;
  form: string;
  pre?: number; // 1-5 valence at open
  post?: number; // 1-5 valence at close
  mins?: number; // episode length, computed at close
  plan?: number; // minutes committed at the gate (absent = open-ended)
  checkins?: Checkin[]; // mid-session re-decisions when a time bound expired
  override?: boolean; // continued past a substitute-first gate
}

const DEFAULT_DURATIONS = [5, 10, 20, 30];

// ---- serialization: gate writes never overlap per note --------------------

const chains = new Map<string, Promise<unknown>>();
function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.then(task, task);
  chains.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

// ---- playbook -------------------------------------------------------------

function playbookPath(): string {
  return join(config.vaultDir, "gates", "playbook.md");
}

const DEFAULT_PLAYBOOK: GateDef[] = [
  {
    id: "twitter",
    label: "Twitter/X",
    warrants: ["check on something", "self-soothe", "bored", "insomnia"],
    substitute: "Audiobook, screen face-down.",
    forms: ["baseline", "substitute-first", "hold-5s", "delta-history"],
    force_form: "baseline",
  },
];

function renderPlaybook(gates: GateDef[]): string {
  return [
    "# Gate playbook",
    "",
    "The roster of gates and their weekly rotation. Each gate's form this week is",
    "`forms[ISO-week mod forms.length]` — predictable within a week, novel on Monday —",
    "unless `force_form` pins one (it starts pinned to `baseline`; clear it to begin rotating).",
    "Edit warrants/substitutes/forms here; actuators fetch the compiled result from the server.",
    "",
    "Forms: `baseline` (warrant + state taps only) · `substitute-first` (leads with the plan)",
    "· `hold-5s` (actuator waits 5s before the taps) · `delta-history` (leads with your own numbers).",
    "",
    "```json",
    JSON.stringify({ gates }, null, 2),
    "```",
    "",
  ].join("\n");
}

/** Read the playbook, creating the default note if none exists. */
async function readPlaybook(): Promise<GateDef[]> {
  const p = playbookPath();
  let text: string;
  try {
    text = await readFile(p, "utf8");
  } catch {
    await mkdir(dirname(p), { recursive: true });
    const rendered = renderPlaybook(DEFAULT_PLAYBOOK);
    recordSelfWrite(relative(config.vaultDir, p), rendered);
    await writeFile(p, rendered, "utf8");
    return DEFAULT_PLAYBOOK;
  }
  const m = FENCE.exec(text);
  if (!m) return [];
  try {
    // The playbook is my own hand-edited note: its gate entries are taken as written.
    const { gates } = JSON.parse(capture(m, 1)) as { gates?: unknown };
    return Array.isArray(gates) ? (gates as GateDef[]) : [];
  } catch (e) {
    // A botched edit here would silently disable EVERY gate — say so.
    console.error(`[gates] playbook JSON does not parse — all gates disabled until fixed: ${String(e)}`);
    return [];
  }
}

/** ISO week number of the configured-timezone "today" — the rotation clock. */
export function isoWeek(dateStr = todayStr()): number {
  const [y = NaN, m = NaN, d = NaN] = dateStr.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  // ISO weeks belong to the year containing their Thursday.
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const jan1 = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date.getTime() - jan1.getTime()) / 86_400_000 + 1) / 7);
}

export function currentForm(gate: GateDef): string {
  if (gate.force_form) return gate.force_form;
  if (!gate.forms.length) return "baseline";
  return gate.forms[isoWeek() % gate.forms.length] ?? "baseline";
}

// ---- evidence notes -------------------------------------------------------

function warrantSlug(warrant: string): string {
  return (
    warrant
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "unsorted"
  );
}

function evidencePath(warrant: string): string {
  return join(config.vaultDir, "evidence", `${warrantSlug(warrant)}.md`);
}

function renderEvidence(warrant: string, rows: EvidenceRow[]): string {
  return [
    `# Evidence — ${warrant}`,
    "",
    "Gate episodes filed under this warrant. `pre`/`post` are 1–5 state taps;",
    "whether it helped is the computed delta, never a question I was asked.",
    "",
    "```json",
    JSON.stringify({ rows }, null, 2),
    "```",
    "",
  ].join("\n");
}

async function readEvidence(warrant: string): Promise<EvidenceRow[]> {
  try {
    const text = await readFile(evidencePath(warrant), "utf8");
    const m = FENCE.exec(text);
    if (!m) return [];
    const { rows } = JSON.parse(capture(m, 1)) as { rows?: unknown }; // rows this module wrote
    return Array.isArray(rows) ? (rows as EvidenceRow[]) : [];
  } catch {
    return [];
  }
}

async function writeEvidence(warrant: string, rows: EvidenceRow[]): Promise<void> {
  const p = evidencePath(warrant);
  let text: string;
  try {
    text = await readFile(p, "utf8");
  } catch {
    await mkdir(dirname(p), { recursive: true });
    const rendered = renderEvidence(warrant, rows);
    recordSelfWrite(relative(config.vaultDir, p), rendered);
    await writeFile(p, rendered, "utf8");
    return;
  }
  const serialized = JSON.stringify({ rows }, null, 2);
  const next = FENCE.exec(text)
    ? text.replace(FENCE, "```json\n" + serialized + "\n```")
    : renderEvidence(warrant, rows);
  recordSelfWrite(relative(config.vaultDir, p), next);
  await writeFile(p, next, "utf8");
}

// ---- open/close correlation ----------------------------------------------

interface Episode {
  warrant: string;
  ts: string;
}

const EPISODES_PATH = join(config.dataDir, "gate-episodes.json");
const EPISODE_WINDOW_MS = 3 * 3600 * 1000; // a close beyond this matches nothing

async function loadEpisodes(): Promise<Record<string, Episode>> {
  try {
    return JSON.parse(await readFile(EPISODES_PATH, "utf8")) as Record<string, Episode>; // saveEpisodes' own file
  } catch {
    return {};
  }
}

async function saveEpisodes(eps: Record<string, Episode>): Promise<void> {
  await mkdir(config.dataDir, { recursive: true });
  await writeFile(EPISODES_PATH, JSON.stringify(eps, null, 2), "utf8");
}

// ---- events ---------------------------------------------------------------

export interface OpenResult {
  form: string;
  message: string; // what the actuator shows (may be empty)
}

/** A gate fired: file the row under its warrant, remember the open episode, and hand the
 *  actuator its form-dependent message. Unknown warrants still record — the menu is a
 *  convenience, not a schema. */
export async function recordOpen(gateId: string, warrant: string, pre?: number, plan?: number): Promise<OpenResult> {
  const gates = await readPlaybook();
  const gate = gates.find((g) => g.id === gateId);
  if (!gate) throw new Error(`unknown gate "${gateId}"`);
  const form = currentForm(gate);
  const ts = new Date().toISOString();

  const row: EvidenceRow = { ts, gate: gateId, form };
  if (pre !== undefined) row.pre = clampState(pre);
  if (plan !== undefined && plan > 0) row.plan = Math.round(plan);

  await enqueue(evidencePath(warrant), async () => {
    const rows = await readEvidence(warrant);
    rows.push(row);
    await writeEvidence(warrant, rows);
  });

  const eps = await loadEpisodes();
  eps[gateId] = { warrant, ts };
  await saveEpisodes(eps);

  return { form, message: await openMessage(gate, form, warrant) };
}

/** A time bound expired and I re-decided mid-session: record the state tap and how many
 *  minutes I re-upped (0 = I left). The episode stays open; close still ends it. */
export async function recordCheckin(gateId: string, state: number, more: number): Promise<boolean> {
  const eps = await loadEpisodes();
  const ep = eps[gateId];
  if (!ep) return false;
  await enqueue(evidencePath(ep.warrant), async () => {
    const rows = await readEvidence(ep.warrant);
    const row = rows.find((r) => r.ts === ep.ts && r.gate === gateId);
    if (!row) return;
    (row.checkins ??= []).push({
      ts: new Date().toISOString(),
      state: clampState(state),
      more: Math.max(0, Math.round(more)),
    });
    await writeEvidence(ep.warrant, rows);
  });
  return true;
}

/** The gate's app closed: attach the post tap to the open episode's row and compute the
 *  episode length. On a substitute-first week, staying ≥2 min past the gate is an override
 *  — inferred here, no extra tap. Returns false if there was nothing to close. */
export async function recordClose(gateId: string, post?: number): Promise<boolean> {
  const { [gateId]: ep, ...rest } = await loadEpisodes();
  if (!ep) return false;
  await saveEpisodes(rest);

  const ageMs = Date.now() - Date.parse(ep.ts);
  if (!(ageMs >= 0 && ageMs <= EPISODE_WINDOW_MS)) return false;
  const mins = Math.round(ageMs / 60_000);

  await enqueue(evidencePath(ep.warrant), async () => {
    const rows = await readEvidence(ep.warrant);
    const row = rows.find((r) => r.ts === ep.ts && r.gate === gateId);
    if (!row) return;
    if (post !== undefined) row.post = clampState(post);
    row.mins = mins;
    if (row.form === "substitute-first" && mins >= 2) row.override = true;
    await writeEvidence(ep.warrant, rows);
  });
  return true;
}

function clampState(n: number): number {
  return Math.min(5, Math.max(1, Math.round(n)));
}

// ---- compiled config + stats ---------------------------------------------

interface WarrantStats {
  n: number; // completed episodes (pre+post) for this warrant on this gate
  meanDelta: number | null;
}

async function statsFor(gateId: string, warrant: string): Promise<WarrantStats> {
  const rows = (await readEvidence(warrant)).filter(
    (r): r is EvidenceRow & { pre: number; post: number } =>
      r.gate === gateId && r.pre !== undefined && r.post !== undefined,
  );
  if (!rows.length) return { n: 0, meanDelta: null };
  const mean = rows.reduce((s, r) => s + (r.post - r.pre), 0) / rows.length;
  return { n: rows.length, meanDelta: Math.round(mean * 100) / 100 };
}

async function openMessage(gate: GateDef, form: string, warrant: string): Promise<string> {
  const stats = await statsFor(gate.id, warrant);
  const history =
    stats.meanDelta !== null
      ? `${warrant} → ${gate.label}: Δ${fmtDelta(stats.meanDelta)} over ${stats.n} episode(s).`
      : "";
  if (form === "substitute-first") {
    return [`Your ${warrant} plan: ${gate.substitute}`, history].filter(Boolean).join(" ");
  }
  if (form === "delta-history") {
    return history || `No history yet for ${warrant} → ${gate.label}. Building it now.`;
  }
  return ""; // baseline / hold-5s: the taps are the whole interaction
}

function fmtDelta(d: number): string {
  return d > 0 ? `+${d}` : `${d}`;
}

/** Everything an actuator needs, compiled: per gate, this week's form and the warrant menu.
 *  Stats ride along so a smarter actuator (extension, widget) can render history itself. */
export async function gateConfig(): Promise<object> {
  const gates = await readPlaybook();
  return {
    week: isoWeek(),
    gates: await Promise.all(
      gates.map(async (g) => ({
        id: g.id,
        label: g.label,
        form: currentForm(g),
        warrants: g.warrants,
        substitute: g.substitute,
        durations: g.durations ?? DEFAULT_DURATIONS,
        // The browser matches hosts with this — omitting it silently un-gates the site.
        ...(g.match ? { match: g.match } : {}),
        stats: Object.fromEntries(
          await Promise.all(g.warrants.map(async (w): Promise<[string, WarrantStats]> => [w, await statsFor(g.id, w)])),
        ),
      })),
    ),
  };
}

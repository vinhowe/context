// Batched verification review surface (`pnpm issue review [--app X] [--tag T] [--against <ref>] [--html [path]] [--json]`).
// Groups awaiting-verification issues by runtime surface, reuses `compareVerificationHistory` to
// detect both direct ancestors and rewritten patch matches against a target ref (default `main`),
// and optionally renders a self-contained vim-navigable HTML dashboard with inline screenshots.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { flagOne, hasFlag, type ParsedArgs } from "./cli.ts";
import type { CliEnv } from "./cli-commands.ts";
import { upstreamProblems, verifyQueue, type IssueFilter } from "./graph.ts";
import { assetMimeType, attachmentName, isVideoAssetExt, type Issue, type IssueAttachment } from "./types.ts";
import { compareVerificationHistory, type HistoryRow } from "./verification-history.ts";

type HistoryStatus = HistoryRow["status"] | "unknown";

interface ReviewItem {
  readonly id: string;
  readonly title: string;
  readonly surface: string;
  readonly tags: readonly string[];
  readonly verifiedAt?: string | undefined;
  readonly verifiedCommit?: string | undefined;
  readonly historyStatus: HistoryStatus;
  readonly matchedCommit?: string | undefined;
  readonly note?: string | undefined;
  readonly proof?: string | undefined;
  readonly attachments: readonly (IssueAttachment & { readonly path: string })[];
  readonly warnings: readonly string[];
}

interface ReviewGroup {
  readonly surface: string;
  readonly items: readonly ReviewItem[];
}

interface ReviewMeta {
  readonly againstRef?: string | undefined;
  readonly targetCommit?: string | undefined;
}

const SURFACE_ORDER = ["sidebar", "agents", "canvas", "canvas-ipad", "issues", "repo"] as const;

function surfaceForIssue(issue: Pick<Issue, "app" | "tags">): string {
  if (issue.app && issue.app.trim().length > 0) return issue.app.trim();
  if (issue.tags.includes("tooling")) return "tooling";
  return "repo";
}

function compareSurfaces(a: string, b: string): number {
  const ia = SURFACE_ORDER.indexOf(a as (typeof SURFACE_ORDER)[number]);
  const ib = SURFACE_ORDER.indexOf(b as (typeof SURFACE_ORDER)[number]);
  if (ia >= 0 && ib >= 0) return ia - ib;
  if (ia >= 0) return -1;
  if (ib >= 0) return 1;
  return a.localeCompare(b);
}

export function buildReviewGroups(
  issues: ReadonlyMap<string, Issue>,
  opts: {
    readonly filter?: IssueFilter | undefined;
    readonly assetPath: (name: string) => string;
    readonly historyRows?: readonly HistoryRow[] | undefined;
  },
): ReviewGroup[] {
  const queue = verifyQueue(issues, opts.filter);
  const historyById = new Map((opts.historyRows ?? []).map((row) => [row.id, row]));
  const bySurface = new Map<string, ReviewItem[]>();

  for (const issue of queue) {
    const surface = surfaceForIssue(issue);
    const latest = issue.verifications?.at(-1);
    const commit = issue.verifiedCommit ?? latest?.commit;
    const history = historyById.get(issue.id);
    const historyStatus: HistoryStatus = history ? history.status : commit ? "unknown" : "unrecorded";
    const matchedCommit =
      history && (history.status === "ancestor" || history.status === "patch-match") ? history.matched : undefined;
    const attachments = issue.attachments.map((a) => ({ ...a, path: opts.assetPath(attachmentName(a)) }));
    const warnings = upstreamProblems(issue, issues).map(
      (p) => `upstream ${p.blockerId} is ${p.status}${p.reopenNote ? `: ${p.reopenNote}` : ""}`,
    );
    const item: ReviewItem = {
      id: issue.id,
      title: issue.title,
      surface,
      tags: issue.tags,
      ...(issue.verifiedAt ? { verifiedAt: issue.verifiedAt } : {}),
      ...(commit ? { verifiedCommit: commit } : {}),
      historyStatus,
      ...(matchedCommit ? { matchedCommit } : {}),
      ...(latest?.note ? { note: latest.note } : {}),
      ...(latest?.proof ? { proof: latest.proof } : {}),
      attachments,
      warnings,
    };
    const list = bySurface.get(surface);
    if (list) list.push(item);
    else bySurface.set(surface, [item]);
  }

  return [...bySurface.entries()]
    .sort(([a], [b]) => compareSurfaces(a, b))
    .map(([surface, items]) => ({ surface, items }));
}

function formatHistoryLabel(item: Pick<ReviewItem, "historyStatus" | "matchedCommit">): string {
  if (item.historyStatus === "patch-match" && item.matchedCommit) {
    return `patch-match ${item.matchedCommit.slice(0, 8)}`;
  }
  return item.historyStatus;
}

export function formatReviewText(groups: readonly ReviewGroup[], meta: ReviewMeta = {}): string {
  const total = groups.reduce((sum, g) => sum + g.items.length, 0);
  if (total === 0) return "No issues awaiting verification.";
  const targetSuffix = meta.againstRef
    ? ` against ${meta.againstRef}${meta.targetCommit ? ` (${meta.targetCommit.slice(0, 8)})` : ""}`
    : "";
  const lines: string[] = [
    `Verification review queue (${String(total)} issues across ${String(groups.length)} surfaces${targetSuffix})`,
    "",
  ];
  for (const group of groups) {
    lines.push(`## ${group.surface} (${String(group.items.length)})`);
    for (const item of group.items) {
      const sha = item.verifiedCommit ? item.verifiedCommit.slice(0, 8) : "no-commit";
      const imgCount = item.attachments.length;
      const metaParts = [sha, formatHistoryLabel(item), imgCount > 0 ? `${String(imgCount)} attachment(s)` : null]
        .filter((v): v is string => v !== null)
        .join(", ");
      const firstTitle = item.title.split("\n")[0] ?? item.title;
      lines.push(`  ${item.id}  ${firstTitle} [${metaParts}]`);
      if (item.note) {
        const firstLine = item.note.split("\n")[0] ?? "";
        lines.push(`    note: ${firstLine}`);
      }
      if (item.proof) lines.push(`    proof: ${item.proof}`);
      for (const w of item.warnings) lines.push(`    WARN: ${w}`);
    }
    lines.push("");
  }
  lines.push("Tip: run `pnpm issue review --html` to inspect before/after screenshots and batch-close.");
  return lines.join("\n");
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderAttachmentHtml(att: IssueAttachment & { readonly path: string }): string {
  const caption = att.caption ? escapeHtml(att.caption) : `${att.sha.slice(0, 8)}.${att.ext}`;
  if (isVideoAssetExt(att.ext)) {
    return `<figure class="shot"><a href="file://${escapeHtml(att.path)}">Video: ${caption}</a><figcaption>${caption}</figcaption></figure>`;
  }
  let src = `file://${att.path}`;
  if (existsSync(att.path)) {
    try {
      const bytes = readFileSync(att.path);
      // Inline images up to 2 MiB so the HTML report works standalone from anywhere.
      if (bytes.byteLength <= 2 * 1024 * 1024) {
        src = `data:${assetMimeType(att.ext)};base64,${bytes.toString("base64")}`;
      }
    } catch {
      // Fall back to local file URI if unreadable.
    }
  }
  return `<figure class="shot"><img src="${escapeHtml(src)}" alt="${caption}" loading="lazy" /><figcaption>${caption}</figcaption></figure>`;
}

export function renderReviewHtml(groups: readonly ReviewGroup[], meta: ReviewMeta = {}): string {
  const total = groups.reduce((sum, g) => sum + g.items.length, 0);
  const headingSuffix = meta.againstRef
    ? ` against ${escapeHtml(meta.againstRef)}${meta.targetCommit ? ` (${escapeHtml(meta.targetCommit.slice(0, 8))})` : ""}`
    : "";
  const pills = [
    `<button type="button" class="pill active" data-surface="all">All (${String(total)})</button>`,
    ...groups.map(
      (g) =>
        `<button type="button" class="pill" data-surface="${escapeHtml(g.surface)}">${escapeHtml(g.surface)} (${String(g.items.length)})</button>`,
    ),
  ].join("");

  const cards = groups
    .flatMap((g) =>
      g.items.map((item) => {
        const sha = item.verifiedCommit ? item.verifiedCommit.slice(0, 8) : "no commit";
        const badgeClass =
          item.historyStatus === "ancestor" || item.historyStatus === "patch-match"
            ? "ok"
            : item.historyStatus === "unmatched" || item.historyStatus === "unresolved"
              ? "warn"
              : "muted";
        const badgeLabel = formatHistoryLabel(item);
        const shots = item.attachments.length
          ? `<div class="shots">${item.attachments.map(renderAttachmentHtml).join("")}</div>`
          : "";
        const note = item.note ? `<pre class="note">${escapeHtml(item.note)}</pre>` : "";
        const proof = item.proof ? `<p class="proof"><strong>Proof:</strong> ${escapeHtml(item.proof)}</p>` : "";
        const warns = item.warnings.map((w) => `<p class="warn-line">WARN: ${escapeHtml(w)}</p>`).join("");
        return `<article class="card" data-id="${escapeHtml(item.id)}" data-surface="${escapeHtml(item.surface)}">
  <header class="card-head">
    <div class="meta-row">
      <span class="chip">${escapeHtml(item.surface)}</span>
      <span class="chip ${badgeClass}">${escapeHtml(badgeLabel)}</span>
      <span class="id">${escapeHtml(item.id)}</span>
      <span class="sha">${escapeHtml(sha)}</span>
    </div>
    <div class="actions">
      <button type="button" class="act" data-act="close" data-id="${escapeHtml(item.id)}">Approve (c)</button>
      <button type="button" class="act" data-act="reject" data-id="${escapeHtml(item.id)}">Reject (r)</button>
    </div>
  </header>
  <h2>${escapeHtml(item.title)}</h2>
  ${warns}${note}${proof}${shots}
</article>`;
      }),
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Verification Review (${String(total)})</title>
<style>
  :root { color-scheme: light dark; --bg: oklch(0.985 0 0); --fg: oklch(0.16 0 0); --muted: oklch(0.48 0 0); --card: oklch(0.96 0 0); --border: oklch(0.88 0 0); --sel: oklch(0.2 0 0); }
  @media (prefers-color-scheme: dark) { :root { --bg: oklch(0.14 0 0); --fg: oklch(0.93 0 0); --muted: oklch(0.65 0 0); --card: oklch(0.18 0 0); --border: oklch(0.28 0 0); --sel: oklch(0.88 0 0); } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif; background: var(--bg); color: var(--fg); }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 20px 16px 96px; }
  .top { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; margin-bottom: 16px; }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; }
  button { font: inherit; cursor: pointer; border-radius: 6px; border: 1px solid var(--border); background: var(--card); color: var(--fg); padding: 4px 10px; }
  .pill.active, .act.chosen { background: var(--fg); color: var(--bg); border-color: var(--fg); }
  .card { border: 1px solid var(--border); background: var(--card); border-radius: 10px; padding: 14px; margin-bottom: 12px; }
  .card.focused { outline: 2px solid var(--sel); outline-offset: 2px; }
  .card-head { display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; align-items: center; }
  .meta-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; color: var(--muted); }
  .chip { padding: 1px 7px; border-radius: 99px; border: 1px solid var(--border); }
  .chip.ok { border-color: oklch(0.62 0.14 148); color: oklch(0.58 0.14 148); }
  .chip.warn { border-color: oklch(0.68 0.14 75); color: oklch(0.62 0.14 75); }
  h1 { font-size: 18px; margin: 0; }
  h2 { font-size: 15px; margin: 8px 0 6px; }
  .note { margin: 6px 0; white-space: pre-wrap; font: inherit; color: var(--fg); background: var(--bg); padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border); }
  .proof, .warn-line { margin: 6px 0; font-size: 13px; color: var(--muted); }
  .warn-line { color: oklch(0.62 0.16 28); font-weight: 600; }
  .shots { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; margin-top: 10px; }
  .shot { margin: 0; border: 1px solid var(--border); border-radius: 8px; padding: 6px; background: var(--bg); }
  .shot img { width: 100%; height: auto; display: block; border-radius: 4px; }
  .shot figcaption { margin-top: 4px; font-size: 12px; color: var(--muted); }
  .dock { position: fixed; left: 0; right: 0; bottom: 0; border-top: 1px solid var(--border); background: var(--bg); padding: 10px 16px; display: flex; gap: 10px; align-items: center; justify-content: space-between; }
  .cmd { flex: 1; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <h1>Verification Review (${String(total)})${headingSuffix}</h1>
    <div class="pills">${pills}</div>
  </div>
  <main id="list">${cards || "<p>No issues awaiting verification.</p>"}</main>
</div>
<footer class="dock">
  <div class="cmd" id="cmd">Keys: j/k navigate, c approve, r reject, y copy command</div>
  <button type="button" id="copy">Copy batch command</button>
</footer>
<script>
  const state = new Map();
  let filter = "all";
  let focusIdx = 0;
  const visible = () => [...document.querySelectorAll(".card")].filter((el) => el.style.display !== "none");
  function buildCommand() {
    const cmds = [];
    for (const [id, act] of state) {
      cmds.push(act === "close" ? "pnpm issue close " + id : 'pnpm issue reject ' + id + ' --note "needs follow-up"');
    }
    return cmds.join(" && ");
  }
  function renderState() {
    for (const card of document.querySelectorAll(".card")) {
      const id = card.dataset.id;
      const chosen = state.get(id);
      for (const btn of card.querySelectorAll(".act")) {
        btn.classList.toggle("chosen", btn.dataset.act === chosen);
      }
    }
    const cmd = buildCommand();
    document.getElementById("cmd").textContent = cmd || "Keys: j/k navigate, c approve, r reject, y copy command";
  }
  function setFocus(idx) {
    const cards = visible();
    for (const c of document.querySelectorAll(".card")) c.classList.remove("focused");
    if (!cards.length) return;
    focusIdx = Math.max(0, Math.min(cards.length - 1, idx));
    cards[focusIdx].classList.add("focused");
    cards[focusIdx].scrollIntoView({ block: "nearest" });
  }
  function toggle(id, act) {
    if (state.get(id) === act) state.delete(id);
    else state.set(id, act);
    renderState();
  }
  document.addEventListener("click", (e) => {
    const pill = e.target.closest(".pill");
    if (pill) {
      filter = pill.dataset.surface;
      for (const p of document.querySelectorAll(".pill")) p.classList.toggle("active", p === pill);
      for (const c of document.querySelectorAll(".card")) {
        c.style.display = filter === "all" || c.dataset.surface === filter ? "" : "none";
      }
      setFocus(0);
      return;
    }
    const act = e.target.closest(".act");
    if (act) toggle(act.dataset.id, act.dataset.act);
  });
  document.getElementById("copy").addEventListener("click", () => {
    const cmd = buildCommand();
    if (cmd) navigator.clipboard?.writeText(cmd);
  });
  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const cards = visible();
    if (e.key === "j") setFocus(focusIdx + 1);
    else if (e.key === "k") setFocus(focusIdx - 1);
    else if ((e.key === "c" || e.key === "r") && cards[focusIdx]) {
      toggle(cards[focusIdx].dataset.id, e.key === "c" ? "close" : "reject");
    } else if (e.key === "y") {
      const cmd = buildCommand();
      if (cmd) navigator.clipboard?.writeText(cmd);
    }
  });
  setFocus(0);
</script>
</body>
</html>
`;
}

function defaultReviewHtmlPath(): string {
  const root = process.platform === "linux" ? join(homedir(), ".cache", "tmp") : tmpdir();
  return join(root, "issue-review.html");
}

export function cmdReview(env: CliEnv, args: ParsedArgs): number {
  const app = flagOne(args, "app");
  const tag = flagOne(args, "tag");
  const explicitAgainst = flagOne(args, "against");
  if (hasFlag(args, "against") && !explicitAgainst) {
    env.err("--against requires a local Git revision");
    return 1;
  }
  const againstRef = explicitAgainst ?? "main";
  const filter: IssueFilter = {
    ...(app ? { app } : {}),
    ...(tag ? { tag } : {}),
  };
  const issues = env.store.project();
  const queue = verifyQueue(issues, filter);

  let historyRows: readonly HistoryRow[] | undefined;
  let targetCommit: string | undefined;
  try {
    const report = compareVerificationHistory(env.cwd, queue, againstRef);
    historyRows = report.rows;
    targetCommit = report.target;
  } catch (err) {
    if (explicitAgainst) {
      env.err(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }

  const meta: ReviewMeta = targetCommit ? { againstRef, targetCommit } : {};
  const groups = buildReviewGroups(issues, {
    filter,
    assetPath: (name) => env.store.assets.path(name),
    historyRows,
  });

  if (hasFlag(args, "html")) {
    const rawOut = flagOne(args, "html") ?? args.positional[0];
    const outPath = rawOut ? resolve(env.cwd, rawOut) : defaultReviewHtmlPath();
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, renderReviewHtml(groups, meta), "utf8");
    const total = groups.reduce((sum, g) => sum + g.items.length, 0);
    env.out(`wrote verification review (${String(total)} issues) to ${outPath}`);
    return 0;
  }

  env.out(hasFlag(args, "json") ? JSON.stringify({ ...meta, groups }, null, 2) : formatReviewText(groups, meta));
  return 0;
}

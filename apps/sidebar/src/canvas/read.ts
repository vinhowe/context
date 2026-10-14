// Reading Canvas, and nothing else: the token can do anything you can do there (submit, post), so
// this is the only way the sync reaches it, and it only ever GETs your planner (the items with
// your own due dates, and whether you've submitted them), page by page. Nothing is ever sent to
// Canvas but the request for a page. What comes back starts as unknown and is checked.
import type { CanvasItem } from "../shared/canvas";

/** The one place asked: your planner. Each next page Canvas offers must be the same place. */
const PLANNER = "/api/v1/planner/items";
/** More pages than any term has (a page is 100 items). */
const MAX_PAGES = 20;
/** What has a due date and is work: not announcements, events or notes. */
const WORK = new Set(["assignment", "quiz", "discussion_topic", "sub_assignment"]);

export interface Reach {
  /** "https://lms.example.edu" */
  base: string;
  token: string;
}

/** A page's address, if it's your planner on that Canvas; else it isn't asked. */
function plannerUrl(base: string, href: string): URL {
  const url = new URL(href, base);
  if (url.origin !== new URL(base).origin || url.pathname !== PLANNER) throw new Error(`not the planner: ${href}`);
  return url;
}

/** The next page, from Canvas's Link header. */
function nextOf(link: string | null): string | undefined {
  return link
    ?.split(",")
    .find((part) => part.includes('rel="next"'))
    ?.match(/<([^>]+)>/)?.[1];
}

async function page(reach: Reach, url: URL): Promise<{ items: unknown[]; next?: string }> {
  const res = await fetch(url, {
    method: "GET",
    headers: { authorization: `Bearer ${reach.token}`, accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Canvas: ${String(res.status)}`);
  const body: unknown = await res.json();
  if (!Array.isArray(body)) throw new Error("Canvas: not a list");
  const next = nextOf(res.headers.get("link"));
  return { items: body, ...(next ? { next } : {}) };
}

/** Every item in your planner due from `from` to `to` (days, "2026-10-13"), as Canvas says it. */
export async function readPlanner(reach: Reach, from: string, to: string): Promise<CanvasItem[]> {
  let url: URL | undefined = plannerUrl(reach.base, `${PLANNER}?start_date=${from}&end_date=${to}&per_page=100`);
  const out: CanvasItem[] = [];
  for (let n = 0; url && n < MAX_PAGES; n++) {
    const got = await page(reach, url);
    out.push(...got.items.flatMap((i) => itemOf(reach.base, i) ?? []));
    url = got.next ? plannerUrl(reach.base, got.next) : undefined;
  }
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

/** Done there: submitted, excused, or ticked off in Canvas's own planner. */
function doneThere(i: Record<string, unknown>): boolean {
  const s = isRecord(i.submissions) ? i.submissions : {};
  const o = isRecord(i.planner_override) ? i.planner_override : {};
  return s.submitted === true || s.excused === true || o.marked_complete === true;
}

/** What names a planner item, if it's work with a course and a title. */
function namesOf(raw: Record<string, unknown>): { item: string; course: number; title: string } | undefined {
  const type = str(raw.plannable_type) ?? "";
  const id = num(raw.plannable_id);
  const course = num(raw.course_id);
  const title = isRecord(raw.plannable) ? str(raw.plannable.title) : undefined;
  if (!WORK.has(type) || id === undefined || course === undefined || !title) return undefined;
  return { item: `${type}-${String(id)}`, course, title };
}

/** One planner item as Canvas says it, if it's work with a course and a title. */
export function itemOf(base: string, raw: unknown): CanvasItem | undefined {
  if (!isRecord(raw) || !isRecord(raw.plannable)) return undefined;
  const names = namesOf(raw);
  if (!names) return undefined;
  const { item, course, title } = names;
  const href = str(raw.html_url);
  return {
    item,
    course: String(course),
    courseName: str(raw.context_name) ?? String(course),
    title,
    due: str(raw.plannable.due_at) ?? str(raw.plannable_date) ?? null,
    url: href ? new URL(href, base).href : base,
    submitted: doneThere(raw),
  };
}

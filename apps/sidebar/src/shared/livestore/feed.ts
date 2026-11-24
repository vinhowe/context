// Stage 1 of the projection (docs/livestore.md): the `facts` table, read into the Model as rows
// arrive. Rows go in in LiveStore's order and are only ever added at the end, except when a rebase
// takes this device's unconfirmed facts out and puts them back after what came between: then the
// row last read isn't where it was, and the Model is built again from the start (it's fast).
import { Model, type Ev } from "../model";
import type { Projection } from "./projection";
import { checkFact } from "./facts";

/** What reading the table needs: rows past a rowid, in order, as plain objects. */
export type ReadRows = (sql: string, bind: Record<string, number>) => readonly unknown[];

interface Row {
  r: number;
  fact: Ev | null;
  id: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** A row of `facts`, its fact checked (null: one this version can't read, skipped). */
function rowOf(v: unknown): Row | null {
  if (!isRecord(v) || typeof v.r !== "number" || typeof v.id !== "string" || typeof v.data !== "string") return null;
  let data: unknown;
  try {
    data = JSON.parse(v.data);
  } catch {
    return { r: v.r, id: v.id, fact: null };
  }
  return { r: v.r, id: v.id, fact: checkFact({ ...v, data }) };
}

const AFTER = "select rowid as r, id, type, at, actor, device, data from facts where rowid > $r order by rowid";
const AT = "select id from facts where rowid = $r";

export class FactFeed {
  model: Model;
  /** The facts read, in order (those this version can read). */
  readonly facts: Ev[] = [];
  private readonly ids = new Set<string>();
  private last = { r: 0, id: "" };

  /** `project`: the projection the Model reads entries from (a fresh one for each rebuild, where
   *  it's given the facts itself; the renderer's LiveStore has them already). */
  constructor(
    private readonly read: ReadRows,
    private readonly project: () => Projection,
  ) {
    this.model = new Model(project());
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** Read what's new. Whether anything changed, and whether the Model was built again. */
  catchUp(): { changed: boolean; rebuilt: boolean } {
    const rebuilt = this.last.r > 0 && !this.stillThere();
    if (rebuilt) this.reset();
    const fresh: Ev[] = [];
    for (const v of this.read(AFTER, { r: this.last.r })) {
      const row = rowOf(v);
      if (!row) continue;
      this.last = { r: row.r, id: row.id };
      if (!row.fact || this.ids.has(row.id)) continue;
      this.ids.add(row.id);
      fresh.push(row.fact);
    }
    this.facts.push(...fresh);
    this.model.applyAll(fresh);
    return { changed: rebuilt || fresh.length > 0, rebuilt };
  }

  private stillThere(): boolean {
    const [at] = this.read(AT, { r: this.last.r });
    return isRecord(at) && at.id === this.last.id;
  }

  private reset(): void {
    this.model = new Model(this.project());
    this.facts.length = 0;
    this.ids.clear();
    this.last = { r: 0, id: "" };
  }
}

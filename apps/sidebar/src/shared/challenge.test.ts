// Challenges and their answers (challenge.ts, report.ts; answering one: daythreads.test.ts): the
// rules the phone keeps too.
import { describe, expect, it } from "vitest";
import { type Model, type Draft } from "./model";
import { reportDrafts, tally } from "./report";
import { inverseOf } from "./undo";
import { newId } from "./ids";
import { localModel } from "$shared/livestore/local";

let clock = Date.parse("2026-11-05T15:00:00Z");
function apply(m: Model, ...drafts: Draft[]): Model {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "mac", ...d });
  }
  return m;
}
const DAY = "2026-11-05";
const AT = "2026-11-05T20:00:00.000Z";
const predict = (words: string): Draft => ({ type: "predict", data: { entry: "a", words } });
const say = (words: string, day = DAY, matched?: "yes" | "partly" | "no"): Draft => ({
  type: "report",
  data: { entry: "a", day, words, ...(matched ? { matched } : {}) },
});
const challenge = (): Model =>
  apply(localModel(), { type: "create", data: { entry: "a", text: "walk before work" } }, predict("calmer"));
const answers = (m: Model) => m.reports.of("a").map((r) => [r.day, r.words, r.matched, r.predicted]);

describe("a prediction", () => {
  it("is the latest said; empty takes it away; undo puts it back", () => {
    const m = challenge();
    expect(m.predictions.of("a")).toBe("calmer");
    const change = [predict("")];
    const back = inverseOf(change, m) ?? [];
    apply(m, ...change);
    expect(m.predictions.of("a")).toBe("");
    apply(m, ...back);
    expect(m.predictions.of("a")).toBe("calmer");
  });
});

describe("an answer", () => {
  it("keeps one per day, the latest said whole; empty words take it away", () => {
    const m = apply(challenge(), say("calm", DAY, "yes"), say("calmer than I thought"), say("tired", "2026-11-04"));
    expect(answers(m)).toEqual([
      [DAY, "calmer than I thought", undefined, "calmer"],
      ["2026-11-04", "tired", undefined, "calmer"],
    ]);
    apply(m, say(""));
    expect(answers(m).map(([day]) => day)).toEqual(["2026-11-04"]);
  });

  it("answers the prediction that stood when it was written, whatever's said later", () => {
    const m = apply(
      challenge(),
      say("yes", "2026-11-04", "yes"),
      predict("calmer and kinder"),
      say("kinder", DAY, "partly"),
    );
    expect(answers(m).map((r) => r[3])).toEqual(["calmer and kinder", "calmer"]);
  });

  it("is undone, words and whether it matched both", () => {
    const m = apply(challenge(), say("calm", DAY, "yes"));
    const change = [say("not really", DAY, "no")];
    const back = inverseOf(change, m) ?? [];
    apply(m, ...change, ...back);
    expect(answers(m)).toEqual([[DAY, "calm", "yes", "calmer"]]);
  });

  it("tallies how its answers went against the prediction", () => {
    const m = apply(
      challenge(),
      say("y", "2026-11-01", "yes"),
      say("y", "2026-11-02", "yes"),
      say("n", "2026-11-03", "no"),
    );
    apply(m, say("?", "2026-11-04"));
    expect(tally(m.reports.of("a"))).toEqual({ yes: 2, partly: 0, no: 1 });
  });

  it("answers a reminder standing, and says nothing of one when none does", () => {
    const m = apply(challenge(), { type: "remind", data: { entry: "a", at: AT } });
    expect(reportDrafts(m, { entry: "a", day: DAY, words: "ok" }).map((d) => d.type)).toEqual(["report", "remind"]);
    apply(m, ...reportDrafts(m, { entry: "a", day: DAY, words: "ok" }));
    expect(reportDrafts(m, { entry: "a", day: DAY, words: "ok" }).map((d) => d.type)).toEqual(["report"]);
  });

  it("ignores what the model doesn't know", () => {
    const m = apply(localModel(), { type: "predict", data: { entry: "zz", words: "x" } }, say("x"));
    expect([m.predictions.of("zz"), m.reports.of("a")]).toEqual(["", []]);
  });
});

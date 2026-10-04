// Timing helpers shared by the measurements: run something a few times, keep the samples, and
// say p50 and p95.

export interface Stat {
  name: string;
  p50: number;
  p95: number;
  n: number;
}

export function stat(name: string, samples: number[]): Stat {
  const s = [...samples].sort((a, b) => a - b);
  const at = (q: number): number => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? NaN;
  return { name, p50: at(0.5), p95: at(0.95), n: s.length };
}

/** `fn` timed `runs` times (after one warm-up run). */
export function time(name: string, fn: () => unknown, runs = 20): Stat {
  fn();
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    fn();
    samples.push(performance.now() - t);
  }
  return stat(name, samples);
}

const ms = (n: number): string => (Number.isNaN(n) ? "-" : n < 10 ? n.toFixed(2) : n.toFixed(0));

/** A table: one row per measurement, a column pair per size. */
export function table(sizes: string[], rows: Map<string, Map<string, Stat>>, budget?: Map<string, number>): string {
  const head = ["", ...sizes.flatMap((s) => [`${s} p50`, "p95"]), ...(budget ? ["budget"] : [])];
  const lines = [...rows].map(([name, bySize]) => [
    name,
    ...sizes.flatMap((s) => {
      const st = bySize.get(s);
      return st ? [ms(st.p50), ms(st.p95)] : ["", ""];
    }),
    ...(budget ? [budget.has(name) ? String(budget.get(name)) : ""] : []),
  ]);
  const widths = head.map((_, i) => Math.max(...[head, ...lines].map((l) => (l[i] ?? "").length)));
  const fmt = (l: string[]) => l.map((c, i) => (i ? c.padStart(widths[i] ?? 0) : c.padEnd(widths[i] ?? 0))).join("  ");
  return [fmt(head), ...lines.map(fmt)].join("\n");
}

// How long a cold start takes, one log line: from Electron starting (and from the launch script,
// run-sidebar.sh, which says when it began) to main's modules loaded, the native module loaded,
// the app ready, the page loaded, and the log handed to it, after which Today is drawn.
const launched = Number(process.env.SIDEBAR_LAUNCHED_AT) || 0;
const seen: string[] = [];
let said = false;

const secs = (ms: number): string => `${(ms / 1000).toFixed(2)}s`;

export function startReached(stage: "modules" | "native" | "ready" | "page" | "log"): void {
  if (said) return;
  seen.push(`${stage} ${secs(performance.now())}`);
  if (stage !== "log") return;
  said = true;
  const script = launched ? `; ${secs(Date.now() - launched)} since the launch script` : "";
  console.log(`[start] ${seen.join(", ")} after Electron started${script}`);
}

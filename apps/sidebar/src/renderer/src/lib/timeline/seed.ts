import type { AgentThreadSummary } from "@context/agents";
import { singlePaneLayout } from "./layout";
import type {
  LiveTabRef,
  OutlinerThreadOption,
  PaneSurface,
  TaskTabSnapshot,
  TimelineState,
  TimelineTask,
  WorkSession,
} from "./types";

const MIN = 60_000;

function closedSnap(uid: string, url: string, title: string, closedAt: number): TaskTabSnapshot {
  return { uid, url, title, favicon: "", closedAt };
}

function pickSampleLayout(candidates: readonly (PaneSurface | null)[]) {
  return singlePaneLayout(candidates.find((c): c is PaneSurface => c !== null) ?? { kind: "picker" });
}

function sampleLookups(
  liveTabs: readonly LiveTabRef[],
  outlinerThreads: readonly OutlinerThreadOption[],
  agentThreads: readonly AgentThreadSummary[],
) {
  return {
    tabAt: (idx: number): string[] => (liveTabs[idx] ? [liveTabs[idx].uid] : []),
    outlinerAt: (idx: number) =>
      outlinerThreads[idx] ? [{ threadId: outlinerThreads[idx].id, title: outlinerThreads[idx].title }] : [],
    agentAt: (idx: number) => {
      const a = agentThreads[idx];
      return a ? [{ environmentId: a.environmentId, threadId: a.threadId, title: a.title }] : [];
    },
    tabSurf: (idx: number): PaneSurface | null =>
      liveTabs[idx] ? { kind: "browser", tabUid: liveTabs[idx].uid } : null,
    outSurf: (idx: number): PaneSurface | null =>
      outlinerThreads[idx] ? { kind: "outliner", threadId: outlinerThreads[idx].id } : null,
    agSurf: (idx: number): PaneSurface | null =>
      agentThreads[idx]
        ? { kind: "agent", environmentId: agentThreads[idx].environmentId, threadId: agentThreads[idx].threadId }
        : null,
  };
}

function sampleTasks(
  now: number,
  liveTabs: readonly LiveTabRef[],
  outlinerThreads: readonly OutlinerThreadOption[],
  agentThreads: readonly AgentThreadSummary[],
): TimelineTask[] {
  const l = sampleLookups(liveTabs, outlinerThreads, agentThreads);
  const sharedTab = l.tabAt(0);
  return [
    {
      id: "sample_tax",
      name: "Tax filing",
      color: "blue",
      createdAt: now - 280 * MIN,
      tabUids: [...sharedTab, ...l.tabAt(1)],
      closedTabs: [
        closedSnap("closed_irs", "https://www.irs.gov/forms-instructions", "IRS Forms & Instructions", now - 160 * MIN),
        closedSnap("closed_stripe", "https://dashboard.stripe.com/reports", "Stripe Billing & Payouts", now - 95 * MIN),
      ],
      outlinerThreads: l.outlinerAt(0),
      agentThreads: l.agentAt(0),
      canvasBoards: [],
      layout: pickSampleLayout([l.tabSurf(0), l.outSurf(0), l.agSurf(0)]),
    },
    {
      id: "sample_pr",
      name: "PR review",
      color: "emerald",
      createdAt: now - 240 * MIN,
      tabUids: [...sharedTab, ...l.tabAt(2)],
      closedTabs: [
        closedSnap(
          "closed_mdn",
          "https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API",
          "WebGPU API, MDN",
          now - 120 * MIN,
        ),
      ],
      outlinerThreads: [...l.outlinerAt(0), ...l.outlinerAt(1)],
      agentThreads: [...l.agentAt(0), ...l.agentAt(1)],
      canvasBoards: [],
      layout: pickSampleLayout([l.tabSurf(2), l.agSurf(1), l.outSurf(1), l.agSurf(0)]),
    },
    {
      id: "sample_payroll",
      name: "Payroll & receipts",
      color: "amber",
      createdAt: now - 150 * MIN,
      tabUids: [...l.tabAt(1)],
      closedTabs: [closedSnap("closed_gusto", "https://app.gusto.com/", "Gusto Payroll Dashboard", now - 110 * MIN)],
      outlinerThreads: l.outlinerAt(2),
      agentThreads: [],
      canvasBoards: [],
      layout: pickSampleLayout([l.tabSurf(1), l.outSurf(2)]),
    },
  ];
}

function sampleSessions(now: number): WorkSession[] {
  return [
    { id: "sample_s1", taskId: "sample_tax", startAt: now - 265 * MIN, endAt: now - 220 * MIN },
    { id: "sample_s2", taskId: "sample_pr", startAt: now - 220 * MIN, endAt: now - 175 * MIN },
    { id: "sample_s3", taskId: "sample_payroll", startAt: now - 140 * MIN, endAt: now - 105 * MIN },
    { id: "sample_s4", taskId: "sample_pr", startAt: now - 105 * MIN, endAt: now - 65 * MIN },
    { id: "sample_s5", taskId: "sample_tax", startAt: now - 28 * MIN, endAt: null },
  ];
}

/**
 * Generates a realistic interleaved workday for disposable design exploration.
 * Connects to whatever live tabs, outliner threads, and agent threads currently exist,
 * and adds realistic closed-tab snapshots so past sessions and 1-click reopen are testable.
 */
export function buildSampleDay(
  now: number,
  liveTabs: readonly LiveTabRef[],
  outlinerThreads: readonly OutlinerThreadOption[],
  agentThreads: readonly AgentThreadSummary[],
): TimelineState {
  return {
    version: 1,
    tasks: sampleTasks(now, liveTabs, outlinerThreads, agentThreads),
    sessions: sampleSessions(now),
    activeTaskId: "sample_tax",
  };
}

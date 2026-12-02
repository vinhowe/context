export type Tier = 1 | 2 | 3 | 4;

export type Mode = "full" | "smoke";

export const ALL_FEATURES = [
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "F13",
  "F14",
  "F15",
  "F16",
  "F17",
  "F18",
  "F19",
  "F20",
] as const;

export type FeatureId = (typeof ALL_FEATURES)[number];

export interface RectBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface TouchPoint {
  x: number;
  y: number;
  id?: number;
  radiusX?: number;
  radiusY?: number;
  force?: number;
}

export interface CdpSession {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  evalJson: <T>(expression: string, guard?: (v: unknown) => v is T) => Promise<T>;
  errors: string[];
  close: () => Promise<void>;
}

export interface PageLaunchOpts {
  width?: number;
  height?: number;
  dpr?: number;
  mobile?: boolean;
  dark?: boolean;
  url?: string;
  guestQuery?: boolean;
  guestRole?: "view" | "edit";
  waitForFonts?: boolean;
}

export interface TestContext {
  mode: Mode;
  repoRoot: string;
  ownerUrl: string;
  guestUrl: string;
  webUrl: string;
  originSecret: string;
  shareSeedB64: string;
  sharePubKeyB64: string;
  screenshotsDir: string;
  savedScreenshots: string[];
  openPage: (opts?: PageLaunchOpts) => Promise<CdpSession>;
  restartServer: () => Promise<void>;
  runCargoTest: (pkg: string, filter: string) => Promise<void>;
}

export interface TestCase<F extends string = FeatureId> {
  id: string;
  tier: Tier;
  features: readonly F[];
  title: string;
  smoke: boolean;
  run: (ctx: TestContext) => Promise<void>;
}

export interface TestOutcome<F extends string = FeatureId> {
  id: string;
  tier: Tier;
  features: readonly F[];
  status: "passed" | "failed" | "manifest";
  ms: number;
  error?: string;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isString(v: unknown): v is string {
  return typeof v === "string";
}

export function isNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isBoolean(v: unknown): v is boolean {
  return typeof v === "boolean";
}

export function isArray(v: unknown): v is unknown[] {
  return Array.isArray(v);
}

export function asRecord(v: unknown, label: string): Record<string, unknown> {
  if (!isRecord(v)) throw new Error(`Expected object for ${label}, got ${typeof v}`);
  return v;
}

export function asString(v: unknown, label: string): string {
  if (!isString(v)) throw new Error(`Expected string for ${label}, got ${typeof v}`);
  return v;
}

export function asNumber(v: unknown, label: string): number {
  if (!isNumber(v)) throw new Error(`Expected finite number for ${label}, got ${String(v)}`);
  return v;
}

export function asBoolean(v: unknown, label: string): boolean {
  if (!isBoolean(v)) throw new Error(`Expected boolean for ${label}, got ${typeof v}`);
  return v;
}

export function asArray(v: unknown, label: string): unknown[] {
  if (!isArray(v)) throw new Error(`Expected array for ${label}, got ${typeof v}`);
  return v;
}

export function parseJsonUnknown(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON for ${label}: ${msg}`, { cause: err });
  }
}

export function assertOk(cond: boolean, message: string): void {
  if (!cond) throw new Error(message);
}

export function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function assertIncludes(haystack: string, needle: string, message: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(`${message}: expected "${haystack.slice(0, 160)}" to include "${needle}"`);
  }
}

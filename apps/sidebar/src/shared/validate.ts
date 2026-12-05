// Runtime validation for incoming facts (events.ts): what comes from the hub or local storage is
// unknown until checked. Unknown event types and malformed payloads return null and are skipped
// without stopping the log.
import type { Ev, EventType } from "./events";

type Obj = Record<string, unknown>;
type Check = (d: Obj) => boolean;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const opt = (v: unknown, fn: (x: unknown) => boolean): boolean => v === undefined || fn(v);
const nil = (v: unknown, fn: (x: unknown) => boolean): boolean => v === null || fn(v);
const isStrs = (v: unknown): boolean => Array.isArray(v) && v.every(isStr);
const isNums = (v: unknown): boolean => Array.isArray(v) && v.every(isNum);
const isOne =
  (xs: readonly unknown[]) =>
  (v: unknown): boolean =>
    xs.includes(v);

const isStance = isOne([1, 2, 3, 4, 5]);
const isOutcome = isOne(["done", "let_go"]);
const isDayOutcome = isOne(["done", "skipped", "slipped"]);
const isMatched = isOne(["yes", "partly", "no"]);
const isSpan = isOne(["day", "week", "month"]);

const isAttachment = (v: unknown): boolean =>
  isObj(v) && v.kind === "image" && isStr(v.sha) && isStr(v.ext) && opt(v.width, isNum) && opt(v.height, isNum);

const isAgentSession = (v: unknown): boolean => isObj(v) && isStr(v.environmentId) && isStr(v.threadId);

const CHECKS: Record<EventType, Check> = {
  create: (d) =>
    isStr(d.entry) && isStr(d.text) && opt(d.attachments, (a) => Array.isArray(a) && a.every(isAttachment)),
  edit: (d) => isStr(d.entry) && isStr(d.text),
  title: (d) => isStr(d.entry) && nil(d.title, isStr),
  file: (d) => isStr(d.entry) && isStr(d.thread) && opt(d.day, isStr),
  unfile: (d) => isStr(d.entry) && isStr(d.thread),
  open: (d) => isStr(d.entry),
  resolve: (d) => isStr(d.entry) && isOutcome(d.outcome),
  cross: (d) => isStr(d.entry) && isBool(d.on),
  delete: (d) => isStr(d.entry),
  restore: (d) => isStr(d.entry),
  private: (d) => isStr(d.thread) && isBool(d.on),
  feel: (d) => isStr(d.entry) && nil(d.stance, isStance),
  order: (d) => isStr(d.thread) && isStrs(d.order),
  todo: (d) => isStr(d.entry) && isBool(d.on),
  agent: (d) => isStr(d.entry) && nil(d.session, isAgentSession),
  commit: (d) =>
    isStr(d.entry) &&
    isStr(d.day) &&
    opt(d.limit, isNum) &&
    opt(d.at, isStr) &&
    opt(d.aim, isStr) &&
    opt(d.part, isStr) &&
    opt(d.with, isStr),
  decline: (d) => isStr(d.entry) && isStr(d.day),
  uncommit: (d) => isStr(d.entry) && isStr(d.day) && opt(d.off, isBool),
  mark: (d) =>
    isStr(d.entry) && isStr(d.day) && nil(d.outcome, isDayOutcome) && opt(d.at, isStr) && opt(d.early, isBool),
  schedule: (d) => isStr(d.entry) && nil(d.opens, isStr),
  arrange: (d) => isStr(d.day) && isStrs(d.order),
  divide: (d) => isStr(d.from) && isStr(d.morning) && isStr(d.afternoon) && isStr(d.evening) && isStr(d.end),
  pin: (d) => isStr(d.entry) && nil(d.thread, isStr) && nil(d.until, isStr),
  unpin: (d) => isStr(d.entry) && nil(d.thread, isStr),
  due: (d) => isStr(d.entry) && opt(d.day, (x) => nil(x, isStr)) && opt(d.lead, isNum),
  task: (d) =>
    isNum(d.color) && nil(d.from, isStr) && opt(d.at, isStr) && opt(d.alongside, isBool) && opt(d.name, isStr),
  back: (d) => opt(d.task, isStr) && opt(d.at, isStr) && opt(d.alongside, isBool),
  leave: (d) => isStr(d.task) && opt(d.at, isStr),
  name: (d) => isStr(d.task) && isStr(d.entry),
  drop: (d) => isStr(d.task),
  compare: (d) => isStr(d.thread) && isStrs(d.items) && isNums(d.picks),
  predict: (d) => isStr(d.entry) && isStr(d.words),
  report: (d) => isStr(d.entry) && isStr(d.day) && isStr(d.words) && opt(d.matched, isMatched),
  remind: (d) => isStr(d.entry) && nil(d.at, isStr),
  buffer: (d) => nil(d.thread, isStr) && isSpan(d.span) && isStr(d.of),
};

const isEventType = (t: unknown): t is EventType => isStr(t) && Object.hasOwn(CHECKS, t);

/** A fact from outside, checked: null if its type is unknown or its payload is invalid. */
export function checkFact(v: unknown): Ev | null {
  if (!isObj(v) || !isEventType(v.type) || !isStr(v.id) || !isStr(v.at) || !isObj(v.data)) return null;
  if (!CHECKS[v.type](v.data)) return null;
  const actor = isStr(v.actor) ? v.actor : "?";
  const device = isStr(v.device) ? v.device : "?";
  return { id: v.id, type: v.type, at: v.at, actor, device, data: v.data } as Ev;
}

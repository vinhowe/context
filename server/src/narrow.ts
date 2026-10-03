// Narrowing for values the type system can't vouch for: parsed JSON, WebSocket frames, and
// whatever a `catch` caught. Small on purpose: callers check the fields they actually read.
import type { RawData } from "ws";

/** Any non-null object (arrays included) whose fields are still unchecked. */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** A loosely-typed field (tool arguments, request bodies) as text, exactly `String(v ?? "")`. */
export function str(v: unknown): string {
  const value: unknown = v ?? "";
  return String(value);
}

/** An error's message, or the thrown value itself (`String(e?.message ?? e)`). */
export function errorMessage(e: unknown): string {
  return String((isRecord(e) ? e.message : undefined) ?? e);
}

/** A Node system error's `code` ("ENOENT", "EEXIST", …), if the thrown value has one. */
export function errorCode(e: unknown): unknown {
  return isRecord(e) ? e.code : undefined;
}

/** For `.catch`: a missing file (ENOENT) reads as null; any other failure still rejects. */
export function missingAsNull(e: unknown): null {
  if (errorCode(e) === "ENOENT") return null;
  throw e;
}

/** A caught value as an Error (what Node's fs and child_process always throw anyway). */
export function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(errorMessage(e));
}

/** Capture group `i` of a match, for groups the pattern always fills (not inside `?`, `|` or `*`). */
export function capture(m: RegExpMatchArray, i: number): string {
  const group = m[i];
  if (group === undefined) throw new Error(`regex group ${i} did not participate in the match`);
  return group;
}

/** The one item of a list, or undefined when it has none or several. */
export function sole<T>(items: readonly T[]): T | undefined {
  return items.length === 1 ? items[0] : undefined;
}

/** A WebSocket frame as text. ws delivers a Buffer by default (binaryType "nodebuffer"). */
export function frameText(raw: RawData): string {
  if (Buffer.isBuffer(raw)) return raw.toString();
  return (Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw)).toString();
}

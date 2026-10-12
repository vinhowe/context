// Who may use the gateway: one token per machine, by name, so one can be taken back alone. Only
// each token's sha256 is kept (a JSON file, name → hash); the token itself is shown once, when
// it's made. A machine's name is its device in the log: "claude-<name>".
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
const sha = (token: string) => createHash("sha256").update(token).digest();

function read(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof v !== "object" || v === null) throw new Error(`${file}: not an object`);
  return Object.fromEntries(Object.entries(v).filter((kv): kv is [string, string] => typeof kv[1] === "string"));
}

/** The machine a bearer token belongs to, or null. Every hash is compared, in constant time. */
export function machineOf(file: string, header: string | undefined): string | null {
  const token = /^Bearer (\S+)$/.exec(header ?? "")?.[1];
  if (!token) return null;
  const given = sha(token);
  let who: string | null = null;
  for (const [name, hex] of Object.entries(read(file))) {
    const kept = Buffer.from(hex, "hex");
    if (kept.length === given.length && timingSafeEqual(kept, given)) who = name;
  }
  return who;
}

/** A new token for `name` (replacing any it had), returned once. */
export function addToken(file: string, name: string): string {
  if (!NAME.test(name)) throw new Error("a name is lowercase letters, digits and dashes");
  const token = randomBytes(32).toString("base64url");
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ ...read(file), [name]: sha(token).toString("hex") }, null, 2) + "\n", {
    mode: 0o600,
  });
  return token;
}

/** Take a machine's token back. */
export function removeToken(file: string, name: string): boolean {
  const all = read(file);
  if (!(name in all)) return false;
  const { [name]: _gone, ...rest } = all;
  writeFileSync(file, JSON.stringify(rest, null, 2) + "\n", { mode: 0o600 });
  return true;
}

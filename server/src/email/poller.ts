// Inbound email channel. The Cloudflare Email Worker (email-worker/) stashes allowlisted
// messages in KV; this poller drains them, turns each into router input, and lets the agent
// decide what to do — same path as bar input. Dedupes by message-id so a failed delete can't
// double-process. Deleting the KV key is the ack; the Worker's 7-day TTL is the safety net.

import { readFile, writeFile } from "node:fs/promises";
import { config } from "../config.js";
import type { Engine } from "../engine.js";

interface EmailRecord {
  from: string;
  fromName?: string;
  subject: string;
  text: string;
  messageId: string;
  date?: string;
  receivedAt: string;
  /** Set when this record came from a forwarded-as-attachment .eml; value is who forwarded it. */
  forwardedBy?: string;
  /** Set on the cover-note record accompanying a batch forward. */
  coverNote?: boolean;
}

export class EmailPoller {
  private token: string | null = null;
  private seen = new Set<string>();
  private base: string;
  private stopped = false;

  constructor(private engine: Engine) {
    const { accountId, kvNamespaceId } = config.cloudflare;
    this.base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces/${kvNamespaceId}`;
  }

  async start(): Promise<void> {
    const { accountId, kvNamespaceId, tokenPath } = config.cloudflare;
    if (!accountId || !kvNamespaceId) {
      console.warn("[email] disabled: set NOTE_AGENT_CF_ACCOUNT and NOTE_AGENT_CF_KV");
      return;
    }
    try {
      this.token = (await readFile(tokenPath, "utf8")).trim();
    } catch {
      console.warn(`[email] disabled: no token at ${tokenPath}`);
      return;
    }
    await this.loadSeen();
    console.log(`[email] poller ON (every ${config.emailPollMs}ms)`);
    const loop = async (): Promise<void> => {
      if (this.stopped) return;
      try {
        await this.tick();
      } catch (e) {
        console.warn("[email] tick error:", e instanceof Error ? e.message : e);
      }
      // `as boolean`: stop() may have run during the tick, whatever the check above narrowed.
      if (!(this.stopped as boolean)) setTimeout(() => void loop(), config.emailPollMs);
    };
    void loop();
  }

  stop(): void {
    this.stopped = true;
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" };
  }

  private async tick(): Promise<void> {
    const res = await fetch(`${this.base}/keys?prefix=email:`, { headers: this.headers() });
    if (!res.ok) {
      console.warn(`[email] list keys ${res.status}`);
      return;
    }
    const body = (await res.json()) as { result?: { name: string }[] };
    const keys = (body.result ?? []).map((k) => k.name);
    for (const key of keys) {
      const vr = await fetch(`${this.base}/values/${encodeURIComponent(key)}`, { headers: this.headers() });
      if (!vr.ok) continue;
      let payload: unknown;
      try {
        payload = JSON.parse(await vr.text());
      } catch {
        await this.del(key); // unparseable — drop it
        continue;
      }
      // A key holds one received message: an array of email records (a batch forward carries
      // several; a normal email is an array of one). Older single-object values still work.
      // Records are the email Worker's own output (email-worker/src/index.ts), trusted as such.
      const emails = (Array.isArray(payload) ? payload : [payload]) as EmailRecord[];
      const fresh: EmailRecord[] = [];
      for (const [idx, email] of emails.entries()) {
        const id = email.messageId || `${key}:${idx}`;
        if (this.seen.has(id)) continue; // dedupe by original message-id
        this.seen.add(id);
        fresh.push(email);
      }
      if (fresh.length) {
        await this.persistSeen();
        await this.ingest(fresh); // one message -> one run, however many emails it carried
      }
      await this.del(key);
    }
  }

  /** One received message -> one run. A batch forward carrying several .eml attachments is
   *  handed to a single agent as one combined message, so it can group them thematically. */
  private async ingest(emails: EmailRecord[]): Promise<void> {
    const [first] = emails;
    if (!first) return; // never: tick only ingests a non-empty batch
    let input: string;
    if (emails.length === 1) {
      input = this.formatEmail(first);
    } else {
      const blocks = emails.map((e, i) => this.formatEmail(e, i + 1)).join("\n\n———\n\n");
      input = `📧 ${emails.length} emails forwarded together — handle them as one set (group related ones; file each appropriately):\n\n${blocks}`;
    }
    console.log(`[email] ingest ${emails.length} email(s); first: ${first.subject || "(no subject)"}`);
    await this.engine.submit({ kind: "today" }, input);
  }

  private formatEmail(email: EmailRecord, n?: number): string {
    const subject = email.subject.trim() || "(no subject)";
    const who = email.fromName ? `${email.fromName} <${email.from}>` : email.from;
    const label = n ? `Email ${n} — ` : "";
    const header = email.coverNote
      ? `${label}Note I wrote above the forwarded batch`
      : email.forwardedBy
        ? `${label}Forwarded email, originally from ${who}${email.date ? ` (${email.date})` : ""} — "${subject}"`
        : `${label}Email from ${who} — "${subject}"`;
    return `${header}\n\n${email.text}`.trim();
  }

  private async del(key: string): Promise<void> {
    await fetch(`${this.base}/values/${encodeURIComponent(key)}`, {
      method: "DELETE",
      headers: this.headers(),
    }).catch(() => undefined);
  }

  private async loadSeen(): Promise<void> {
    try {
      const arr: unknown = JSON.parse(await readFile(config.emailSeenPath, "utf8"));
      if (Array.isArray(arr)) this.seen = new Set(arr as string[]); // our own file (persistSeen)
    } catch {
      /* first run */
    }
  }

  private async persistSeen(): Promise<void> {
    const arr = [...this.seen].slice(-500); // bound the dedupe memory
    this.seen = new Set(arr);
    await writeFile(config.emailSeenPath, JSON.stringify(arr)).catch(() => undefined);
  }
}

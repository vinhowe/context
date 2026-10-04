// Cloudflare Email Worker for notes@example.com.
//
// A deliberately dumb channel adapter: catch inbound mail, allowlist the sender, parse it,
// and drop it in KV. It does no thinking — the note-agent server on neutron polls KV, turns
// each email into router input, and the agent decides what to do.
//
// Batch forwards: if the message carries forwarded emails as attachments (.eml /
// message/rfc822 — Gmail's "Forward as attachment"), we fan out one KV entry per forwarded
// message so each is routed on its own merits, plus the cover note if you typed one.
//
// Types for `env` come from worker-configuration.d.ts (`npx wrangler types`; rerun it after
// changing wrangler.toml).

import PostalMime, { type Attachment, type Email } from "postal-mime";

/** One email as the server's poller reads it (server/src/email). */
interface InboxRecord {
  from: string;
  fromName: string;
  subject: string;
  text: string;
  messageId: string;
  date: string;
  receivedAt: string;
  forwardedBy?: string;
  coverNote?: boolean;
}

const WEEK_SECONDS = 60 * 60 * 24 * 7;

function record(email: Email, extra: Partial<InboxRecord> = {}): InboxRecord {
  return {
    from: email.from?.address ?? "",
    fromName: email.from?.name ?? "",
    subject: (email.subject ?? "").trim(),
    text: (email.text ?? "").trim(),
    messageId: email.messageId ?? "",
    date: email.date ?? "",
    receivedAt: new Date().toISOString(),
    ...extra,
  };
}

function allowed(from: string, allowlist: string): boolean {
  const allow = allowlist
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return !allow.length || allow.includes(from.toLowerCase());
}

const isForward = (a: Attachment) =>
  a.mimeType === "message/rfc822" || (a.filename ?? "").toLowerCase().endsWith(".eml");

/** The records one received message turns into. */
async function recordsFor(outer: Email, forwardedBy: string): Promise<InboxRecord[]> {
  const forwarded = outer.attachments.filter(isForward);
  const records: InboxRecord[] = [];
  for (const att of forwarded) {
    try {
      records.push(record(await new PostalMime().parse(att.content), { forwardedBy }));
    } catch {
      // Skip an unparseable attachment; don't fail the whole batch.
    }
  }
  // No forwarded emails -> the message itself is the input. With forwarded emails, also keep
  // a non-empty cover note (something you typed above the forward) so it isn't lost.
  if (forwarded.length === 0) records.push(record(outer));
  else if ((outer.text ?? "").trim()) records.push(record(outer, { coverNote: true }));
  // Fallback: if every forwarded attachment failed to parse and there was no cover note,
  // don't drop the message — store the outer email itself.
  if (records.length === 0) records.push(record(outer));
  return records;
}

export default {
  async email(message, env) {
    if (!allowed(message.from, env.ALLOWLIST)) {
      // Reject rather than silently drop, so a stranger gets a bounce and I get a signal.
      message.setReject("Sender not allowed");
      return;
    }
    const records = await recordsFor(await new PostalMime().parse(message.raw), message.from);
    // One write per received message: the whole batch goes under a single key (a JSON array),
    // so a big forward isn't a burst of KV writes. The poller expands it into a run per message.
    const key = `email:${String(Date.now())}:${crypto.randomUUID()}`;
    // 7-day safety net; the poller deletes the key once it has ingested the batch.
    await env.INBOX.put(key, JSON.stringify(records), { expirationTtl: WEEK_SECONDS });
  },
} satisfies ExportedHandler<Env>;

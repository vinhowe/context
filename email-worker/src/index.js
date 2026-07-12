// Cloudflare Email Worker for notes@example.com.
//
// A deliberately dumb channel adapter: catch inbound mail, allowlist the sender, parse it,
// and drop it in KV. It does no thinking — the note-agent server on neutron polls KV, turns
// each email into router input, and the agent decides what to do.
//
// Batch forwards: if the message carries forwarded emails as attachments (.eml /
// message/rfc822 — Gmail's "Forward as attachment"), we fan out one KV entry per forwarded
// message so each is routed on its own merits, plus the cover note if you typed one.

import PostalMime from "postal-mime";

function record(email, extra) {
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

export default {
  async email(message, env) {
    const from = (message.from || "").toLowerCase();
    const allow = (env.ALLOWLIST || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (allow.length && !allow.includes(from)) {
      // Reject rather than silently drop, so a stranger gets a bounce and I get a signal.
      message.setReject("Sender not allowed");
      return;
    }

    const outer = await new PostalMime().parse(message.raw);
    const forwarded = (outer.attachments || []).filter(
      (a) => a.mimeType === "message/rfc822" || (a.filename || "").toLowerCase().endsWith(".eml"),
    );

    const records = [];
    for (const att of forwarded) {
      try {
        const inner = await new PostalMime().parse(att.content);
        records.push(record(inner, { forwardedBy: message.from }));
      } catch {
        // Skip an unparseable attachment; don't fail the whole batch.
      }
    }
    // No forwarded emails -> the message itself is the input. With forwarded emails, also keep
    // a non-empty cover note (something you typed above the forward) so it isn't lost.
    const coverText = (outer.text ?? "").trim();
    if (forwarded.length === 0) {
      records.push(record(outer));
    } else if (coverText) {
      records.push(record(outer, { coverNote: true }));
    }

    // Fallback: if every forwarded attachment failed to parse and there was no cover note,
    // don't drop the message — store the outer email itself.
    if (records.length === 0) records.push(record(outer));

    // One write per received message: the whole batch goes under a single key (a JSON array),
    // so a big forward isn't a burst of KV writes. The poller expands it into a run per message.
    const key = `email:${Date.now()}:${crypto.randomUUID()}`;
    await env.INBOX.put(key, JSON.stringify(records), {
      // 7-day safety net; the poller deletes the key once it has ingested the batch.
      expirationTtl: 60 * 60 * 24 * 7,
    });
  },
};

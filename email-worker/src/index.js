// Cloudflare Email Worker for notes@example.com.
//
// A deliberately dumb channel adapter: catch inbound mail, allowlist the sender, parse it,
// and drop it in KV. It does no thinking — the note-agent server on neutron polls KV, turns
// each email into router input, and the agent decides what to do. Mirrors the design rule
// that a channel adapter only moves external data inward; the run is where judgment lives.

import PostalMime from "postal-mime";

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

    const email = await new PostalMime().parse(message.raw);
    const record = {
      from: message.from,
      to: message.to,
      subject: email.subject ?? message.headers.get("subject") ?? "",
      text: (email.text ?? "").trim(),
      messageId: email.messageId ?? message.headers.get("message-id") ?? "",
      receivedAt: new Date().toISOString(),
    };

    const key = `email:${Date.now()}:${crypto.randomUUID()}`;
    await env.INBOX.put(key, JSON.stringify(record), {
      // 7-day safety net; the poller deletes each key once it has ingested it.
      expirationTtl: 60 * 60 * 24 * 7,
    });
  },
};

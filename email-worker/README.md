# notes@example.com — inbound email channel

A Cloudflare Email Worker that catches mail to `notes@example.com`, allowlists the sender, and
drops the parsed message into a KV namespace. The note-agent server on neutron polls that KV
(`server/src/email/poller.ts`) and routes each email like bar input.

```
you ──▶ notes@example.com ──▶ Cloudflare Email Routing ──▶ Worker ──▶ KV
                                                                    │
neutron: EmailPoller ◀── polls KV ── drains, deletes ◀────────────┘
        └─▶ engine.submit(...) ── router run ── records / proposes / (later) replies
```

Everything runs on Cloudflare's free tier (Email Routing + Workers 100k req/day + KV).

## Deploy

1. Create a Cloudflare API token (My Profile → API Tokens → Custom) with, scoped to the one
   account + the `example.test` zone:
   - Account · Workers Scripts · Edit
   - Account · Workers KV Storage · Edit
   - Zone · Email Routing · Edit
   - Zone · DNS · Edit
   - Zone · Zone · Read
2. Put it on neutron: `echo 'TOKEN' > ~/.cf-token && chmod 600 ~/.cf-token`
3. `cd email-worker && bash scripts/deploy.sh` — creates the KV namespace, deploys the Worker,
   enables Email Routing, routes `notes@example.com` → the Worker, and prints the account + KV ids.
4. Start the server with those ids:
   `NOTE_AGENT_EMAIL=1 NOTE_AGENT_CF_ACCOUNT=<acct> NOTE_AGENT_CF_KV=<kv> ... tsx src/index.ts`

The allowlist (`user@example.com`) lives in `wrangler.toml` `[vars]`.

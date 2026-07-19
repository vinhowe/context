# Twitter gate — iOS Shortcuts setup

Two Personal Automations on the phone. The server does all the thinking (form rotation,
messages, evidence rows); the Shortcuts are dumb actuators: menu → menu → one POST.
Server: `http://neutron:9310` (tailnet MagicDNS; fallback `http://100.64.0.10:9310`).
Tailscale must be up on the phone or the POST just fails silently — that's fine, no data
beats wrong data.

## Automation 1 — gate open

Shortcuts → Automation → New → **App** → Choose *X* → **Is Opened** → **Run Immediately**
(no "Ask Before Running"). Actions:

1. **List** — items: `check on something` · `self-soothe` · `bored` · `insomnia`
   (keep in sync with `gates/playbook.md`; the server accepts unlisted warrants too).
2. **Choose from List** — prompt: `Why?`
3. **List** — items: `1` `2` `3` `4` `5`
4. **Choose from List** — prompt: `Right now? (1 rough – 5 good)`
5. **Get Contents of URL** —
   - URL: `http://neutron:9310/gate/open`
   - Method: POST, Request Body: JSON
   - Fields: `gate` = `twitter` (Text) · `warrant` = *Chosen Item* (from step 2) ·
     `pre` = *Chosen Item* (from step 4, as Number)
6. **Get Dictionary Value** — key `message` from *Contents of URL*.
7. **If** *Dictionary Value* *has any value* → **Show Notification** with it → **End If**.
   (On baseline weeks the message is empty and nothing shows.)

## Automation 2 — gate close

Same, but **Is Closed**. Actions:

1. **List** `1`–`5` → **Choose from List**, prompt: `Now? (1 rough – 5 good)`
2. **Get Contents of URL** — POST `http://neutron:9310/gate/close`, JSON:
   `gate` = `twitter` · `post` = *Chosen Item* (Number).

The server pairs the close with the last open (≤3h window), computes `mins`, and on
substitute-first weeks marks `override: true` if you stayed ≥2 min past the gate — no
extra tap. A close with no matching open is a recorded no-op (`closed: false`).

## What lands where

- Rows: `evidence/<warrant>.md` in the vault, fenced JSON — `{ts, gate, form, pre, post,
  mins, override}`. "Did it help" is the computed `post - pre`, never asked.
- Gate roster / warrants / substitute plan / weekly form rotation: `gates/playbook.md`.
  Edit it in Obsidian; the server recompiles on every request. `force_form` starts pinned
  to `baseline` — clear it once there's enough data for delta-history to mean something.

## Later upgrades (not now)

- `hold-5s` form: add a **Wait 5 seconds** before step 1 of Automation 1 (or make the
  Shortcut fetch `/gate/config` and branch on `form`).
- More gates: add an entry to the playbook, duplicate the automations with the new
  app + `gate` id.

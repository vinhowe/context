# Note-backed document API

A deterministic API for structured documents stored in Markdown notes. It shares the
note-agent WebSocket listener (port 9310), but has independent subscriptions: **do not send
`hello`** for document access. `hello` belongs to the agent overlay's notification delivery.
No model runs, Context entities, or UI framework are involved in document operations.

## Registering a document

Set `NOTE_AGENT_DOCUMENTS` to an absolute path to a trusted JSON file containing an array of
bindings. No bindings are enabled by default. Missing/malformed configured files fail startup.
An example is in `docs/documents.example.json`. Each binding has:

- `id`: stable API identifier, independent of the note path.
- `storage`: `{ "note": "context.md", "format": "json-fence" }`, relative to the vault.
- `schema`: application schema identifier/version, e.g. `context/v1`.
- `jsonSchema`: draft-07 JSON Schema for the data, validated by Ajv (strict mode).
- `initialData`: valid empty state, returned without creating a missing note.
- optional `activity`: `{ "destination": "daily" }`, enabling commit activity entries.

Bindings are trusted server configuration, not registrations accepted from arbitrary clients.
Paths must be visible vault-relative Markdown files, without traversal or symlinks. Daily
notes cannot also be canonical document files. Only one binding can own a file. Multiple
bindings can share an identical schema. This API inherits the existing server's tailnet trust
boundary; it does not introduce per-user authentication or expose a new listener.

## Wire protocol

Requests/replies use string `id` values for correlation. Public TypeScript definitions are in
`packages/shared/src/documents.ts`.

```json
{ "type": "document.get", "id": "r1", "document": "context" }
```

Response: `document.state` with `id` and `state`:

```json
{
  "document": "context",
  "schema": "context/v1",
  "data": { "version": 2, "nextID": 1, "threads": [] },
  "revision": null,
  "exists": false
}
```

`revision` is the SHA-256 of the entire note, including surrounding prose, or `null` for a
missing note. `schema` identifies the data contract; the storage envelope has its own version.

`document.subscribe` has the same request fields as `get`. It immediately returns
`document.state`, then pushes `document.changed {state}` on commits and external note changes.
Malformed external edits produce `document.error`, preserving the client's last valid state;
deletion produces `exists: false`. Notifications can repeat; deduplicate by revision.
`document.unsubscribe` returns `document.unsubscribed`. Disconnect removes all subscriptions;
reconnect must resubscribe, which also fetches a fresh snapshot. No incremental event cursor.

```json
{
  "type": "document.commit",
  "id": "r2",
  "document": "context",
  "operationId": "5bcbf202-0941-4133-ad0a-c913c481e1ad",
  "baseRevision": null,
  "changes": [
    { "op": "replace", "path": "/nextID", "value": 2 },
    { "op": "add", "path": "/threads/-", "value": { "example": "supply a complete valid thread" } }
  ],
  "activity": {
    "text": "Started a conversation about walking more",
    "references": ["context"]
  }
}
```

`changes` is RFC 6902 JSON Patch against **data only**, never envelope metadata. Supports add,
remove, replace, move, copy, test, and RFC 6901 pointer escaping. All changes are applied to a
copy, the complete result is schema-validated, then one canonical note write occurs. A failed
patch/test/schema check writes nothing. The example binding is a structural starting point;
a production client should register a full domain schema and implement its semantic rules.

`document.committed` includes `id`, `operationId`, current `state`, `replayed`, and
`activityPending`. Success confirms canonical storage, not necessarily daily projection.
`activityPending: true` means the edit is saved and activity will retry in the background.

`document.error` includes `id` (for requests), `document`, `code`, `message`, and, for a stale
revision, current `state`. Codes include `conflict`, `invalid_request`, `invalid_patch`,
`invalid_data`, `invalid_document`, `unknown_document`, `invalid_path`, `operation_reused`,
and `storage_error`. Do not overwrite malformed note content with the initial state.

## Offline, conflicts, and retries

Persist pending intended actions on the client. Submit a patch based on the last read revision.
On `conflict`, re-evaluate the action against returned state; do not blindly replay positional
array patches against a different document. An automatic rebase is an app decision (an append
may be safe; conflicting message edits may need user input). Submit a rebased action with a
new operation ID. A new request correlation ID alone does not identify a new operation.

For a lost response, retry the **same operation ID, baseline, patch, and activity**. JSON object
key ordering and correlation ID do not affect identity. Successful operation receipts survive
server restart in the canonical note. An identical retry returns `replayed: true` and the
current document state (which may include subsequent edits), without applying the patch again.
Reusing the ID for different contents fails. IDs are scoped per document. Receipts are not
pruned automatically; retention/compaction requires a future explicit retry-horizon contract.

## Storage and migration

A newly created note contains one fenced JSON block:

````markdown
```json
{
  "formatVersion": 1,
  "schema": "context/v1",
  "data": { "version": 2, "nextID": 1, "threads": [] },
  "receipts": []
}
```
````

The reader requires exactly one complete top-level `json` fence. It ignores example fences
nested within a larger Markdown fence. Existing malformed/ambiguous notes are errors. Updates
replace only that block and preserve outside text; freeform prose belongs outside the fence.
Data and successful-operation receipts are committed together, not in separate databases.
The receipts contain operation fingerprints, server timestamps, and optional activity payloads.
They do not keep old document snapshots or patches.

The transport returns only data, schema, and revision. A future readable-Markdown storage
adapter can replace the JSON envelope while preserving that API. Migration must preserve IDs,
application relationships, and retry/activity metadata, and invalidate old revisions. Editing
or restoring the note is authoritative: removing receipts also removes their retry protection.

## Daily projection

Activity is supplied by the client, never inferred from a JSON diff. References are Obsidian
wikilink targets. The server assigns the commit's date/time in the vault timezone; an offline
capture can retain its original timestamp in data, but its activity appears on the commit day.

Entries go in a dedicated `document-activity` comment-delimited region, before the existing
terminal `# threads` region when present. Unrelated prose is preserved. Each entry has a stable
hashed document/operation marker, making retries idempotent. The settle pipeline ignores this
owned region when detecting manual edits to daily notes. Activity writes are self-registered.

The canonical receipt is also the durable projection work item. Startup, subsequent commits,
and a one-minute recovery loop replay receipts; entries already present are skipped. A failed
projection never rolls back committed data. A damaged daily region is left untouched, with
activity pending until it is repaired. These are derived regions: deleting them causes recovery
to rebuild them. Text payloads are historical snapshots; later document edits/deletions do not
redact receipts or daily history. Clients that want live message contents should send links or
embeds rather than duplicate message bodies. An explicit history-redaction policy is future work.

## Concurrency boundary

All document operations and their daily mirrors share an in-process queue. Note replacements
use a same-directory temporary file, fsync, a final baseline check, atomic rename, and directory
fsync. The two notes are not a filesystem transaction; durable receipt replay closes that gap.

**This is not filesystem-wide compare-and-swap.** Obsidian sync, human editors, agents, and older
note-agent writers do not participate in the document queue. A writer can still race between
the final baseline check and rename. Strict exclusion across all vault writers would require
coordinating those writers or a filesystem/sync service with conditional writes. Run a single
document-server process per vault. Revision checks handle observed edits and serialize document
clients, but must not be advertised as eliminating every external-writer race.

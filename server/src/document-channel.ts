import type { DocumentRequest, DocumentResponse } from "@note-agent/shared";
import { DocumentError, type DocumentStore } from "./documents.js";
import { isRecord } from "./narrow.js";

/** The fields every request needs before it reaches the store, which validates the rest. */
function isRequest(m: unknown): m is DocumentRequest {
  return (
    isRecord(m) && typeof m.id === "string" && m.id.length > 0 && m.id.length <= 128 && typeof m.document === "string"
  );
}

/** Independent subscription channel: never registers a client for agent notifications. */
export class DocumentChannel {
  private peers = new Map<object, { send: (m: DocumentResponse) => void; subscriptions: Set<string> }>();
  constructor(private store: DocumentStore) {}
  connect(key: object, send: (m: DocumentResponse) => void): void {
    this.peers.set(key, { send, subscriptions: new Set() });
  }
  disconnect(key: object): void {
    this.peers.delete(key);
  }
  async handle(key: object, message: unknown): Promise<void> {
    const peer = this.peers.get(key);
    if (!peer) return;
    try {
      if (!isRequest(message)) throw new DocumentError("invalid_request", "Request requires string id and document.");
      const m = message;
      switch (m.type) {
        case "document.get":
          peer.send({ type: "document.state", id: m.id, state: await this.store.get(m.document) });
          return;
        case "document.subscribe": {
          // Register before the read so an intervening commit cannot be missed.
          peer.subscriptions.add(m.document);
          try {
            peer.send({ type: "document.state", id: m.id, state: await this.store.get(m.document) });
          } catch (e) {
            peer.subscriptions.delete(m.document);
            throw e;
          }
          return;
        }
        case "document.unsubscribe":
          peer.subscriptions.delete(m.document);
          peer.send({ type: "document.unsubscribed", id: m.id, document: m.document });
          return;
        case "document.commit": {
          const result = await this.store.commit(m);
          peer.send({ type: "document.committed", id: m.id, operationId: m.operationId, ...result });
          await this.publish(m.document);
          return;
        }
        default:
          throw new DocumentError("invalid_request", "Unknown document request.");
      }
    } catch (error) {
      const e =
        error instanceof DocumentError
          ? error
          : new DocumentError("storage_error", "Document storage failed; retry with the same operation ID.");
      if (!(error instanceof DocumentError)) console.error("[documents] request failed:", error);
      const m = isRecord(message) ? message : {};
      peer.send({
        type: "document.error",
        id: typeof m.id === "string" ? m.id : undefined,
        document: typeof m.document === "string" ? m.document : "",
        code: e.code,
        message: e.message,
        state: e.state,
      });
    }
  }
  async noteChanged(path: string): Promise<void> {
    for (const id of this.store.documentsForPath(path)) await this.publish(id);
  }
  private async publish(document: string): Promise<void> {
    const interested = [...this.peers.values()].filter((p) => p.subscriptions.has(document));
    if (!interested.length) return;
    let message: DocumentResponse;
    try {
      message = { type: "document.changed", state: await this.store.get(document) };
    } catch (e) {
      message = {
        type: "document.error",
        document,
        code: e instanceof DocumentError ? e.code : "storage_error",
        message: e instanceof DocumentError ? e.message : "Unable to read changed document.",
      };
    }
    for (const peer of interested) peer.send(message);
  }
}

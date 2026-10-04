/** Generic note-backed documents. No app-specific entities appear on this wire. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonPatch =
  | { op: "add" | "replace" | "test"; path: string; value: JsonValue }
  | { op: "remove"; path: string }
  | { op: "move" | "copy"; from: string; path: string };
export interface DocumentActivity {
  text: string;
  references?: string[];
}
export interface DocumentState {
  document: string;
  schema: string;
  data: JsonValue;
  /** Hash of the complete note; null means the note does not exist yet. */
  revision: string | null;
  exists: boolean;
}
export type DocumentRequest =
  | { type: "document.get" | "document.subscribe" | "document.unsubscribe"; id: string; document: string }
  | {
      type: "document.commit";
      id: string;
      document: string;
      operationId: string;
      baseRevision: string | null;
      changes: JsonPatch[];
      activity?: DocumentActivity;
    };
export type DocumentResponse =
  | { type: "document.state"; id: string; state: DocumentState }
  | { type: "document.unsubscribed"; id: string; document: string }
  | {
      type: "document.committed";
      id: string;
      operationId: string;
      state: DocumentState;
      replayed: boolean;
      activityPending: boolean;
    }
  | { type: "document.changed"; state: DocumentState }
  | {
      type: "document.error";
      id?: string;
      document: string;
      code: string;
      message: string;
      state?: DocumentState;
    };

import type { NoteAgentApi } from "../../../preload/index.js";

declare global {
  interface Window {
    noteAgent: NoteAgentApi;
  }
}

export {};

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CanvasNodeJson, UploadedBlob } from "./types.ts";

interface UploadResult {
  boardId: string;
  batchesCommitted: number;
  cardsPopulated: number;
}

async function callMcpTool(serverUrl: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${serverUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  if (!res.ok) throw new Error(`MCP ${name} failed (${res.status}): ${await res.text()}`);
  const body = (await res.json()) as {
    error?: { message?: string };
    result?: { isError?: boolean; content?: { text?: string }[] };
  };
  if (body.error) throw new Error(`MCP ${name} error: ${body.error.message ?? "unknown"}`);
  if (body.result?.isError) throw new Error(`MCP ${name} tool error: ${body.result.content?.[0]?.text ?? "unknown"}`);
  return body.result;
}

/** Upload deduplicated local asset files (`<assetsDir>/<imageHash>.*`) to `POST /api/blobs`. */
export async function uploadLocalAssets(
  serverUrl: string,
  assetsDir: string,
  imageHashes: string[],
  fileByHash: Map<string, string>,
): Promise<Map<string, UploadedBlob>> {
  const uploaded = new Map<string, UploadedBlob>();
  for (const hash of imageHashes) {
    const rel = fileByHash.get(hash);
    if (!rel) continue;
    const bytes = await readFile(join(assetsDir, rel));
    const res = await fetch(`${serverUrl}/api/blobs`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: bytes,
    });
    if (!res.ok) throw new Error(`Blob upload failed for ${hash} (${res.status}): ${await res.text()}`);
    const data = (await res.json()) as { sha256: string; mime: string };
    uploaded.set(hash, { sha256: data.sha256, mime: data.mime });
  }
  return uploaded;
}

/** Hydrate site-direct favicons via `GET /api/favicon?host=...` for a deduplicated list of hosts. */
export async function hydrateFavicons(serverUrl: string, hosts: string[]): Promise<Map<string, UploadedBlob>> {
  const result = new Map<string, UploadedBlob>();
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < hosts.length) {
      const host = hosts[cursor++];
      if (!host) continue;
      try {
        const res = await fetch(`${serverUrl}/api/favicon?host=${encodeURIComponent(host)}`);
        if (!res.ok) continue;
        const data = (await res.json()) as { sha256?: string | null; mime?: string | null };
        if (data.sha256 && data.mime) result.set(host, { sha256: data.sha256, mime: data.mime });
      } catch {
        // Non-fatal: site may block or be offline; card renders clean fallback globe.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, hosts.length) }, () => worker()));
  return result;
}

async function ensureBoardId(serverUrl: string, options: { boardId?: string; title: string }): Promise<string> {
  if (options.boardId) return options.boardId;
  const res = await fetch(`${serverUrl}/api/boards`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: options.title }),
  });
  if (!res.ok) throw new Error(`Create board failed (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { board: { id: string } };
  return data.board.id;
}

async function commitNodesInBatches(serverUrl: string, boardId: string, nodes: CanvasNodeJson[]): Promise<number> {
  let batchesCommitted = 0;
  let batch: CanvasNodeJson[] = [];
  let batchBytes = 0;
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    await callMcpTool(serverUrl, "canvas_dispatch_command", {
      board_id: boardId,
      command: { cmd: "replace_nodes", remove: [], insert: batch },
    });
    batchesCommitted += 1;
    batch = [];
    batchBytes = 0;
  };
  for (const node of nodes) {
    const approxBytes = JSON.stringify(node).length + 2;
    if (batch.length >= 250 || (batch.length > 0 && batchBytes + approxBytes > 450_000)) await flush();
    batch.push(node);
    batchBytes += approxBytes;
  }
  await flush();
  return batchesCommitted;
}

async function populateCardTexts(
  serverUrl: string,
  boardId: string,
  cardTexts: { nodeId: string; text: string }[],
): Promise<number> {
  let cardsPopulated = 0;
  let idx = 0;
  const worker = async (): Promise<void> => {
    while (idx < cardTexts.length) {
      const item = cardTexts[idx++];
      if (!item?.text) continue;
      await callMcpTool(serverUrl, "canvas_edit_card_text", {
        board_id: boardId,
        node_id: item.nodeId,
        utf16_start: 0,
        utf16_delete_len: 0,
        insert_text: item.text,
      });
      cardsPopulated += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, cardTexts.length) }, () => worker()));
  return cardsPopulated;
}

/** Create or select the target board, commit nodes in size-capped batches, and populate card Markdown. */
export async function uploadBoardToServer(
  serverUrl: string,
  options: { boardId?: string; title: string },
  nodes: CanvasNodeJson[],
  cardTexts: { nodeId: string; text: string }[],
): Promise<UploadResult> {
  const boardId = await ensureBoardId(serverUrl, options);
  const batchesCommitted = await commitNodesInBatches(serverUrl, boardId, nodes);
  const cardsPopulated = await populateCardTexts(serverUrl, boardId, cardTexts);
  return { boardId, batchesCommitted, cardsPopulated };
}

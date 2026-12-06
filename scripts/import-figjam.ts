#!/usr/bin/env node
/**
 * Reusable FigJam -> Infinite Canvas single-board importer CLI.
 *
 * Usage:
 *   node scripts/import-figjam.ts --from-json <dump.json> [--assets-dir <dir>] [--server <url>] [--board-id <id>] [--title <title>] [--dry-run]
 *   node scripts/import-figjam.ts --url <figjam-url> [--token $FIGMA_TOKEN] [--server <url>] [--board-id <id>] [--title <title>] [--dry-run]
 */

import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { convertFigJamDump } from "./figjam/convert.ts";
import { extractFileKeyFromUrl, fetchFigJamViaRest } from "./figjam/figma-rest.ts";
import type { FigJamDump, UploadedBlob } from "./figjam/types.ts";
import { hydrateFavicons, uploadBoardToServer, uploadLocalAssets } from "./figjam/upload.ts";

interface CliArgs {
  fromJson?: string;
  assetsDir?: string;
  url?: string;
  token?: string;
  server: string;
  boardId?: string;
  title?: string;
  dryRun: boolean;
  help: boolean;
}

const VALUE_FLAGS: Record<
  string,
  keyof Pick<CliArgs, "fromJson" | "assetsDir" | "url" | "token" | "server" | "boardId" | "title">
> = {
  "--from-json": "fromJson",
  "--assets-dir": "assetsDir",
  "--url": "url",
  "--token": "token",
  "--server": "server",
  "--board-id": "boardId",
  "--title": "title",
};

function parseCliArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    server: process.env.CANVAS_SERVER_URL ?? "http://127.0.0.1:4174",
    token: process.env.FIGMA_TOKEN,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else {
      const field = VALUE_FLAGS[arg];
      const val = argv[i + 1];
      if (field && val) {
        out[field] = field === "server" ? val.replace(/\/$/, "") : val;
        i += 1;
      }
    }
  }
  return out;
}

async function indexAssetsDir(dir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const name of await readdir(dir)) {
    const stem = name.replace(/\.[^.]+$/, "");
    if (stem) map.set(stem, name);
  }
  return map;
}

function collectImageHashes(dump: FigJamDump): string[] {
  const hashes = new Set<string>();
  for (const n of dump.nodes) {
    for (const f of n.fills ?? []) {
      if (f.visible !== false && f.type === "IMAGE" && f.imageHash) hashes.add(f.imageHash);
    }
  }
  return [...hashes];
}

function collectUnfurlHosts(dump: FigJamDump): string[] {
  const hosts = new Set<string>();
  for (const n of dump.nodes) {
    const raw = n.linkUnfurlData?.url;
    if (!raw) continue;
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (host) hosts.add(host);
    } catch {
      // ignore invalid URL
    }
  }
  return [...hosts];
}

async function loadInput(
  args: CliArgs,
): Promise<{ dump: FigJamDump; assetsDir?: string; fileByHash: Map<string, string> }> {
  if (args.fromJson) {
    const dump = JSON.parse(await readFile(args.fromJson, "utf8")) as FigJamDump;
    const fileByHash = args.assetsDir ? await indexAssetsDir(args.assetsDir) : new Map<string, string>();
    return { dump, assetsDir: args.assetsDir, fileByHash };
  }
  if (args.url) {
    if (!args.token) throw new Error("--url mode requires FIGMA_TOKEN or --token");
    const fileKey = extractFileKeyFromUrl(args.url);
    const assetsDir = args.assetsDir ?? join(homedir(), ".cache", "tmp", `figjam-assets-${fileKey}`);
    const fetched = await fetchFigJamViaRest(fileKey, args.token, assetsDir);
    return { dump: fetched.dump, assetsDir, fileByHash: fetched.fileByHash };
  }
  throw new Error("Pass either --from-json <dump.json> or --url <figjam-url>");
}

async function runImport(args: CliArgs): Promise<void> {
  const { dump, assetsDir, fileByHash } = await loadInput(args);
  const imageHashes = collectImageHashes(dump);
  const title = args.title ?? (dump.title || "Imported FigJam Board");

  if (args.dryRun) {
    const fakeBlobs = new Map<string, UploadedBlob>(
      imageHashes.map((h) => [h, { sha256: "0".repeat(64), mime: "image/png" }]),
    );
    const converted = convertFigJamDump(dump, fakeBlobs, new Map());
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          title,
          totalNodes: converted.nodes.length,
          cardsWithText: converted.cardTexts.length,
          imageHashes: imageHashes.length,
          stats: converted.stats,
        },
        null,
        2,
      ),
    );
    return;
  }

  const blobs = assetsDir
    ? await uploadLocalAssets(args.server, assetsDir, imageHashes, fileByHash)
    : new Map<string, UploadedBlob>();
  const favicons = await hydrateFavicons(args.server, collectUnfurlHosts(dump));
  const converted = convertFigJamDump(dump, blobs, favicons);
  const result = await uploadBoardToServer(
    args.server,
    { boardId: args.boardId, title },
    converted.nodes,
    converted.cardTexts,
  );
  const extraHosts = converted.linkHosts.filter((h) => !favicons.has(h));
  if (extraHosts.length > 0) await hydrateFavicons(args.server, extraHosts);

  console.log(
    JSON.stringify(
      {
        boardId: result.boardId,
        title,
        server: args.server,
        totalNodes: converted.nodes.length,
        batchesCommitted: result.batchesCommitted,
        cardsPopulated: result.cardsPopulated,
        blobsUploaded: blobs.size,
        faviconsHydrated: favicons.size,
        stats: converted.stats,
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage:\n  node scripts/import-figjam.ts --from-json <dump.json> [--assets-dir <dir>] [--server <url>] [--board-id <id>] [--title <title>] [--dry-run]\n  node scripts/import-figjam.ts --url <figjam-url> [--token $FIGMA_TOKEN] [--server <url>] [--board-id <id>] [--title <title>] [--dry-run]",
    );
    return;
  }
  await runImport(args);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

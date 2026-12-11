import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vitest";

import {
  buildContextHtmlRenderTheme,
  dynamicToolBody,
  dynamicToolCopyText,
  dynamicToolFailed,
  dynamicToolHasDetail,
  dynamicToolHtmlRender,
  dynamicToolIcon,
  dynamicToolIsInline,
  dynamicToolLabel,
  dynamicToolSentMessage,
  type DynamicToolItem,
} from "./dynamicTool";
import { expandable, itemText } from "./transcript";

const NOW = DateTime.makeUnsafe(1_700_000_000_000);

function makeTool(overrides: Partial<DynamicToolItem> = {}): DynamicToolItem {
  return {
    type: "dynamic_tool",
    id: "item-tool-1",
    threadId: "thread-1",
    runId: "run-1",
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: NOW,
    completedAt: NOW,
    updatedAt: NOW,
    toolName: null,
    input: {},
    output: undefined,
    ...overrides,
  } as unknown as DynamicToolItem;
}

describe("dynamicToolLabel", () => {
  it("renders T3 built-in MCP tool calls with tense-aware labels when title is null", () => {
    expect(dynamicToolLabel(makeTool({ toolName: "t3-code.t3_thread_read", status: "running" }))).toBe(
      "Reading a T3 thread",
    );
    expect(dynamicToolLabel(makeTool({ toolName: "t3-code.t3_thread_read", status: "completed" }))).toBe(
      "Read a T3 thread",
    );
    expect(dynamicToolLabel(makeTool({ toolName: "t3-code.t3_worktree_status", status: "completed" }))).toBe(
      "Got thread worktree status",
    );
    expect(dynamicToolLabel(makeTool({ toolName: "t3-code.delegate_task", status: "failed" }))).toBe(
      "Delegate a child task",
    );
  });

  it("prefers provider title when present and falls back to classified or raw toolName", () => {
    expect(
      dynamicToolLabel(
        makeTool({
          toolName: "Read",
          title: "Read /home/vin/dev/note-agent/CLAUDE.md",
          input: { Path: "/home/vin/dev/note-agent/CLAUDE.md" },
        }),
      ),
    ).toBe("Read /home/vin/dev/note-agent/CLAUDE.md");

    expect(
      dynamicToolLabel(
        makeTool({
          toolName: "Read",
          title: null,
          input: { file_path: "packages/agents/src/lib/t3.ts" },
        }),
      ),
    ).toBe("Read packages/agents/src/lib/t3.ts");

    expect(dynamicToolLabel(makeTool({ toolName: "weather.get_weather", title: null }))).toBe("weather.get_weather");
    expect(dynamicToolLabel(makeTool({ toolName: null, title: null }))).toBe("Tool call");
  });
});

describe("dynamicToolIcon", () => {
  it("maps semantic activities and T3 tool surfaces to @context/ui icons", () => {
    expect(dynamicToolIcon(makeTool({ toolName: "Read", input: { file_path: "a.ts" } }))).toBe("file-text");
    expect(dynamicToolIcon(makeTool({ toolName: "t3-code.preview_status" }))).toBe("globe");
    expect(dynamicToolIcon(makeTool({ toolName: "t3-code.pull_request_read" }))).toBe("git-branch");
    expect(dynamicToolIcon(makeTool({ toolName: "t3-code.device_list" }))).toBe("monitor");
    expect(dynamicToolIcon(makeTool({ toolName: "t3-code.t3_thread_read" }))).toBe("code");
  });
});

describe("dynamicToolFailed and dynamicToolSentMessage", () => {
  it("detects provider failures and MCP isError results", () => {
    expect(dynamicToolFailed(makeTool({ status: "failed" }))).toBe(true);
    expect(dynamicToolFailed(makeTool({ status: "completed", output: { isError: true, error: "boom" } }))).toBe(true);
    expect(dynamicToolFailed(makeTool({ status: "completed", output: { ok: true } }))).toBe(false);
  });

  it("extracts inline markdown from completed send_to_user calls only", () => {
    const completed = makeTool({
      toolName: "t3-code.send_to_user",
      status: "completed",
      output: { sentMessage: "Draft ready for review" },
    });
    expect(dynamicToolSentMessage(completed)).toBe("Draft ready for review");
    expect(dynamicToolSentMessage(makeTool({ ...completed, status: "running" }))).toBeNull();
  });
});

describe("dynamicToolHasDetail, dynamicToolBody, and transcript integration", () => {
  it("treats empty completed calls with no output as non-expandable and calls with args or output as expandable", () => {
    const empty = makeTool({ toolName: "t3-code.orchestrator_capabilities", input: {} });
    expect(dynamicToolHasDetail(empty)).toBe(false);
    expect(expandable(empty)).toBe(false);

    const runningEmpty = makeTool({ toolName: "t3-code.orchestrator_capabilities", status: "running", input: {} });
    expect(expandable(runningEmpty)).toBe(true);

    const withArgs = makeTool({ toolName: "t3-code.t3_thread_read", input: { threadId: "t-1", limit: 20 } });
    expect(dynamicToolHasDetail(withArgs)).toBe(true);
    expect(expandable(withArgs)).toBe(true);

    const withOutputOnly = makeTool({
      toolName: "t3-code.t3_worktree_status",
      input: {},
      output: { attached: true, branch: "main" },
    });
    expect(dynamicToolHasDetail(withOutputOnly)).toBe(true);
    expect(expandable(withOutputOnly)).toBe(true);
  });

  it("formats structured args, loading state, omitted fallback, and yy copy text", () => {
    const item = makeTool({
      toolName: "t3-code.t3_thread_read",
      input: { threadId: "t-1", limit: 50 },
      outputOmitted: true,
    });
    expect(dynamicToolBody(item, undefined)).toMatchObject({
      loading: true,
      output: null,
      outputOmitted: false,
    });

    const loaded = makeTool({
      ...item,
      outputOmitted: false,
      output: { thread: { threadId: "t-1" } },
    });
    const body = dynamicToolBody(item, loaded);
    expect(body.loading).toBe(false);
    expect(body.args).toEqual([
      { key: "threadId", text: "t-1", inlineJson: false },
      { key: "limit", text: "50", inlineJson: true },
    ]);
    expect(body.output).toContain('"threadId": "t-1"');

    expect(dynamicToolBody(item, item)).toMatchObject({
      loading: false,
      output: null,
      outputOmitted: true,
    });

    const copied = itemText(loaded);
    expect(copied).toBe(dynamicToolCopyText(loaded));
    expect(copied).toContain("Read a T3 thread");
    expect(copied).toContain("threadId: t-1");
    expect(copied).toContain('"threadId": "t-1"');
  });

  it("extracts inline html_render references, marks them non-expandable, and builds themed variables", () => {
    const htmlRender = {
      attachmentId: "thread-1-chart-html",
      title: "Disk Space Breakdown",
      height: 645,
      heights: [
        [320, 900],
        [728, 645],
      ],
    };
    const item = makeTool({
      toolName: "t3-code.html_render",
      status: "completed",
      input: { title: "Disk Space Breakdown", height: 645 },
      output: { htmlRender },
    });

    expect(dynamicToolHtmlRender(item)).toEqual(htmlRender);
    expect(dynamicToolIsInline(item)).toBe(true);
    expect(dynamicToolHasDetail(item)).toBe(false);
    expect(expandable(item)).toBe(false);
    expect(itemText(item)).toBe("Disk Space Breakdown");

    expect(dynamicToolHtmlRender(makeTool({ ...item, status: "running" }))).toBeNull();
    expect(dynamicToolHtmlRender(makeTool({ ...item, output: { htmlRender, isError: true } }))).toBeNull();

    const theme = buildContextHtmlRenderTheme("dark", (name) =>
      name === "--background" ? "oklch(0.14 0 0)" : undefined,
    );
    expect(theme.appearance).toBe("dark");
    expect(theme.variables["--background"]).toBe("oklch(0.14 0 0)");
    expect(theme.variables["--chart-1"]).toBeTruthy();
  });

  it("extracts tool-output PNG images (e.g. html_preview screenshots) when text output is empty", () => {
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const preview = makeTool({
      toolName: "t3-code.html_preview",
      status: "completed",
      input: {},
      output: [{ type: "image", data: pngBase64, mimeType: "image/png" }],
    });

    expect(dynamicToolHasDetail(preview)).toBe(true);
    expect(expandable(preview)).toBe(true);
    const body = dynamicToolBody(preview, preview);
    expect(body.output).toBeNull();
    expect(body.images).toEqual([{ _tag: "tool-output-image", threadId: "thread-1", itemId: "item-tool-1", index: 0 }]);
  });
});

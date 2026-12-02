import { describe, expect, it, vi } from "vitest";

import {
  runProviderSearch,
  type SurfacePaletteCommand,
  type SurfacePaletteItem,
  type SurfacePaletteProvider,
} from "./palette-provider";
import { rankQuickItems, type QuickAction } from "./switcher";

const GLOBAL_ACTIONS: readonly QuickAction[] = [
  {
    kind: "action",
    key: "action:newThread",
    actionId: "newThread",
    title: "New thread",
    shortcut: "gn",
    keywords: "start",
  },
];

function makeCanvasProvider(active: boolean): SurfacePaletteProvider {
  const commands: SurfacePaletteCommand[] = [
    {
      kind: "command",
      key: "canvas:cmd:insert.live_frame",
      title: "New Live App Frame",
      surface: "Canvas",
      category: "Insert",
      keywords: "insert.live_frame canvas",
      enabled: true,
      run: vi.fn(),
    },
    {
      kind: "command",
      key: "canvas:cmd:align.left",
      title: "Align Left",
      surface: "Canvas",
      category: "Align",
      keywords: "align.left canvas",
      enabled: false,
      disabledReason: "Select 2+ items",
      run: vi.fn(),
    },
  ];
  const boards: SurfacePaletteItem[] = [
    {
      kind: "surface_item",
      key: "canvas:board:arch",
      title: "Architecture",
      badge: "Board",
      icon: "board",
      isCurrent: active,
      keywords: "arch canvas board",
      run: vi.fn(),
    },
  ];
  return {
    id: "canvas",
    label: "Canvas",
    isActive: () => active,
    getCommands: () => commands,
    getItems: () => boards,
    search: (query) =>
      Promise.resolve([
        {
          kind: "surface_item",
          key: "canvas:hit:arch",
          title: "Architecture",
          subtitle: `Matched ${query}`,
          badge: "Match",
          icon: "match",
          run: vi.fn(),
        },
      ]),
  };
}

describe("unified surface palette provider", () => {
  it("puts active surface commands first in browse mode and keeps boards visible when inactive", () => {
    const activeRows = rankQuickItems({
      targets: [],
      actions: GLOBAL_ACTIONS,
      mruKeys: [],
      query: "",
      providers: [makeCanvasProvider(true)],
    });
    expect(activeRows[0]?.item.key).toBe("canvas:cmd:insert.live_frame");
    expect(activeRows[0]?.section).toBe("commands");
    expect(activeRows.some((r) => r.item.key === "canvas:board:arch" && r.section === "boards")).toBe(true);

    const inactiveRows = rankQuickItems({
      targets: [],
      actions: GLOBAL_ACTIONS,
      mruKeys: [],
      query: "",
      providers: [makeCanvasProvider(false)],
    });
    expect(inactiveRows.some((r) => r.section === "commands")).toBe(false);
    expect(inactiveRows.some((r) => r.item.key === "canvas:board:arch" && r.section === "boards")).toBe(true);
  });

  it("ranks enabled active surface commands ahead of disabled ones and merges async search hits", async () => {
    const provider = makeCanvasProvider(true);
    const ac = new AbortController();
    const hits = await runProviderSearch([provider], "live frame", ac.signal);
    expect(hits).toHaveLength(1);

    const rows = rankQuickItems({
      targets: [],
      actions: GLOBAL_ACTIONS,
      mruKeys: [],
      query: "live frame",
      providers: [provider],
      asyncHits: hits,
    });
    expect(rows[0]?.item.key).toBe("canvas:cmd:insert.live_frame");
    expect(rows.some((r) => r.item.key === "canvas:hit:arch")).toBe(true);
  });
});

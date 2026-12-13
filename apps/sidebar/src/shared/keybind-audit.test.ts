// Cross-layer keybind conflict audit across OS app-menu, browser shortcuts, workspace multiplexer,
// and reserved composer/switcher/editor/web-app chords. Runs in `pnpm check` so dual-ownership bugs
// (like Cmd+W double-firing) and capture-phase collisions (like Cmd+Shift+Enter) fail before commit.
import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { buildAppMenuTemplate } from "../main/app-menu.js";
import { matchMultiplexKey } from "../renderer/src/lib/timeline/multiplex-keys.js";
import { matchBrowserShortcut, type BrowserShortcutInput } from "./browser-shortcuts.js";

interface KeySpec {
  readonly key: string;
  readonly code: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

const CODE_BY_KEY: Readonly<Record<string, string>> = {
  "\\": "Backslash",
  "|": "Backslash",
  "[": "BracketLeft",
  "]": "BracketRight",
  "{": "BracketLeft",
  "}": "BracketRight",
  "=": "Equal",
  "+": "Equal",
  "-": "Minus",
  Enter: "Enter",
  Tab: "Tab",
  Escape: "Escape",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
};

function codeForKey(key: string): string {
  const mapped = CODE_BY_KEY[key];
  if (mapped) return mapped;
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return key;
}

function asShortcutInput(spec: KeySpec): BrowserShortcutInput {
  return { ...spec, repeat: false };
}

function asKeyboardEvent(spec: KeySpec): KeyboardEvent {
  return {
    key: spec.key,
    code: spec.code,
    metaKey: spec.meta,
    ctrlKey: spec.control,
    altKey: spec.alt,
    shiftKey: spec.shift,
    repeat: false,
    target: null,
  } as unknown as KeyboardEvent;
}

function formatChord(spec: KeySpec): string {
  const parts: string[] = [];
  if (spec.meta) parts.push("Meta");
  if (spec.control) parts.push("Ctrl");
  if (spec.alt) parts.push("Alt");
  if (spec.shift) parts.push("Shift");
  parts.push(spec.key);
  return parts.join("+");
}

function flattenMenu(items: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  const out: MenuItemConstructorOptions[] = [];
  for (const item of items) {
    out.push(item);
    if (Array.isArray(item.submenu)) out.push(...flattenMenu(item.submenu));
  }
  return out;
}

function hasAny(set: ReadonlySet<string>, names: readonly string[]): boolean {
  return names.some((n) => set.has(n));
}

function parseAccelerator(accel: string, isMac: boolean): KeySpec {
  const tokens = accel.split("+");
  const rawKey = tokens[tokens.length - 1] ?? "";
  const mods = new Set(tokens.slice(0, -1));
  const primary = mods.has("CmdOrCtrl");
  const meta = (primary && isMac) || hasAny(mods, ["Cmd", "Command"]);
  const control = (primary && !isMac) || hasAny(mods, ["Ctrl", "Control"]);
  const alt = hasAny(mods, ["Alt", "Option"]);
  const shift = mods.has("Shift");
  const key = rawKey.length === 1 ? (shift ? rawKey.toUpperCase() : rawKey.toLowerCase()) : rawKey;
  return { key, code: codeForKey(key), meta, control, alt, shift };
}

function appMenuAccelerators(platform: NodeJS.Platform): readonly { readonly label: string; readonly spec: KeySpec }[] {
  const items = flattenMenu(
    buildAppMenuTemplate({ onCloseActive: vi.fn(), onReopenTab: vi.fn(), onCloseWindow: vi.fn(), platform }),
  );
  const isMac = platform === "darwin";
  return items
    .filter(
      (i): i is MenuItemConstructorOptions & { readonly accelerator: string } => typeof i.accelerator === "string",
    )
    .map((i) => ({ label: i.label ?? i.accelerator, spec: parseAccelerator(i.accelerator, isMac) }));
}

const SWEEP_KEYS: readonly string[] = [
  ..."abcdefghijklmnopqrstuvwxyz".split(""),
  ..."0123456789".split(""),
  "\\",
  "[",
  "]",
  "=",
  "-",
  "Enter",
  "Tab",
  "Escape",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
];

const SWEEP_MODS = [
  { meta: true, control: false, alt: false, shift: false },
  { meta: true, control: false, alt: false, shift: true },
  { meta: true, control: false, alt: true, shift: false },
  { meta: true, control: false, alt: true, shift: true },
  { meta: false, control: true, alt: false, shift: false },
  { meta: false, control: true, alt: false, shift: true },
  { meta: false, control: true, alt: true, shift: false },
  { meta: false, control: true, alt: true, shift: true },
] as const;

function buildKeySweep(): KeySpec[] {
  const out: KeySpec[] = [];
  for (const mod of SWEEP_MODS) {
    for (const rawKey of SWEEP_KEYS) {
      const key = mod.shift && rawKey.length === 1 && /[a-z]/.test(rawKey) ? rawKey.toUpperCase() : rawKey;
      out.push({ key, code: codeForKey(rawKey), ...mod });
    }
  }
  return out;
}

function assertPaneChordParity(spec: KeySpec, isMac: boolean): void {
  const muxCmd = matchMultiplexKey(asKeyboardEvent(spec), isMac);
  const browserAction = matchBrowserShortcut(asShortcutInput(spec), isMac);
  const hostCmd = browserAction?.kind === "host" ? browserAction.command : null;
  const chord = `${isMac ? "darwin" : "linux"} ${formatChord(spec)}`;
  if (muxCmd) {
    expect(hostCmd, `${chord}: multiplex "${muxCmd}" missing or colliding in browser-shortcuts`).toBe(muxCmd);
  }
  if (hostCmd?.startsWith("pane-")) {
    expect(muxCmd, `${chord}: browser pane chord "${hostCmd}" missing in multiplex-keys`).toBe(hostCmd);
  }
}

describe("cross-layer keybind conflict audit", () => {
  it("gives app-menu exclusive ownership of its accelerators across browser and multiplex matchers", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const isMac = platform === "darwin";
      const accels = appMenuAccelerators(platform);
      expect(accels.length).toBeGreaterThanOrEqual(3);
      for (const { label, spec } of accels) {
        const desc = `${platform} app-menu "${label}" (${formatChord(spec)})`;
        expect(
          matchBrowserShortcut(asShortcutInput(spec), isMac),
          `${desc} duplicated in browser-shortcuts`,
        ).toBeNull();
        expect(matchMultiplexKey(asKeyboardEvent(spec), isMac), `${desc} duplicated in multiplex-keys`).toBeNull();
      }
    }
  });

  it("never lets multiplex-keys or app-menu hijack composer/editor chords (Enter, Cmd+Shift+Enter, Tab, Esc)", () => {
    const editorReserved: KeySpec[] = [
      { key: "Enter", code: "Enter", meta: false, control: false, alt: false, shift: false },
      { key: "Enter", code: "Enter", meta: false, control: false, alt: false, shift: true },
      { key: "Enter", code: "Enter", meta: true, control: false, alt: false, shift: false },
      { key: "Enter", code: "Enter", meta: true, control: false, alt: false, shift: true },
      { key: "Enter", code: "Enter", meta: false, control: true, alt: false, shift: false },
      { key: "Enter", code: "Enter", meta: false, control: true, alt: false, shift: true },
      { key: "Tab", code: "Tab", meta: false, control: false, alt: false, shift: false },
      { key: "Tab", code: "Tab", meta: false, control: false, alt: false, shift: true },
      { key: "Escape", code: "Escape", meta: false, control: false, alt: false, shift: false },
      { key: "[", code: "BracketLeft", meta: false, control: true, alt: false, shift: false },
    ];

    for (const platform of ["darwin", "linux"] as const) {
      const isMac = platform === "darwin";
      const menuChords = new Set(appMenuAccelerators(platform).map((a) => formatChord(a.spec)));
      for (const spec of editorReserved) {
        const chord = formatChord(spec);
        expect(
          matchMultiplexKey(asKeyboardEvent(spec), isMac),
          `${platform} ${chord} hijacks composer/editor`,
        ).toBeNull();
        expect(menuChords.has(chord), `${platform} app-menu hijacks composer/editor (${chord})`).toBe(false);
      }
    }
  });

  it("keeps exact pane-* chord parity between multiplex-keys and browser-shortcuts with zero collisions", () => {
    const sweep = buildKeySweep();
    for (const isMac of [true, false]) {
      for (const spec of sweep) assertPaneChordParity(spec, isMac);
    }
  });

  it("never collides between multiplex-keys and switcher or Agents Ctrl-vim chords", () => {
    const ctrlVimKeys = ["c", "d", "u", "e", "y", "j", "k", "n", "p", "w"];
    for (const isMac of [true, false]) {
      const env = isMac ? "darwin" : "linux";
      for (const key of ctrlVimKeys) {
        const spec: KeySpec = { key, code: codeForKey(key), meta: false, control: true, alt: false, shift: false };
        expect(
          matchMultiplexKey(asKeyboardEvent(spec), isMac),
          `${env} Ctrl+${key} collides with multiplex-keys`,
        ).toBeNull();
      }
      const quickSpec: KeySpec = { key: "t", code: "KeyT", meta: isMac, control: !isMac, alt: false, shift: false };
      expect(matchMultiplexKey(asKeyboardEvent(quickSpec), isMac)).toBeNull();
      for (const shift of [false, true]) {
        const mruSpec: KeySpec = { key: "Tab", code: "Tab", meta: false, control: true, alt: false, shift };
        expect(matchMultiplexKey(asKeyboardEvent(mruSpec), isMac)).toBeNull();
      }
    }
  });

  it("never intercepts page-overridable chords (Cmd+F/G/E/D/P/Shift+S) pre-page in browser-shortcuts", () => {
    const pageOverridable = [
      { key: "f", shift: false },
      { key: "g", shift: false },
      { key: "G", shift: true },
      { key: "e", shift: false },
      { key: "d", shift: false },
      { key: "p", shift: false },
      { key: "S", shift: true },
    ] as const;
    for (const platform of ["darwin", "linux"] as const) {
      const isMac = platform === "darwin";
      const menuChords = new Set(appMenuAccelerators(platform).map((a) => formatChord(a.spec)));
      for (const { key, shift } of pageOverridable) {
        const spec: KeySpec = { key, code: codeForKey(key), meta: isMac, control: !isMac, alt: false, shift };
        expect(
          matchBrowserShortcut(asShortcutInput(spec), isMac),
          `${platform} ${formatChord(spec)} must stay post-page in app-menu (not pre-page before-input-event)`,
        ).toBeNull();
        expect(
          menuChords.has(formatChord(spec)),
          `${platform} ${formatChord(spec)} missing post-page app-menu fallback`,
        ).toBe(true);
      }
    }
  });

  it("leaves standard OS Edit and web-app chords (Cmd+K/B/C/V/X/A/Z) completely free", () => {
    const reserved = [
      { key: "k", shift: false },
      { key: "b", shift: false },
      { key: "c", shift: false },
      { key: "v", shift: false },
      { key: "x", shift: false },
      { key: "a", shift: false },
      { key: "z", shift: false },
      { key: "Z", shift: true },
    ] as const;
    for (const isMac of [true, false]) {
      for (const { key, shift } of reserved) {
        const spec: KeySpec = { key, code: codeForKey(key), meta: isMac, control: !isMac, alt: false, shift };
        expect(matchBrowserShortcut(asShortcutInput(spec), isMac), `browser hijacked ${formatChord(spec)}`).toBeNull();
        expect(matchMultiplexKey(asKeyboardEvent(spec), isMac), `multiplex hijacked ${formatChord(spec)}`).toBeNull();
      }
    }
  });
});

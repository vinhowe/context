const APPLE_MODS = new Set(["⌘", "⇧", "⌥"]);

/** Split a shortcut string (e.g. "⇧⌘Z", "⌘↵", "Ctrl+Shift+Z", "V") into individual keycap tokens. */
export function parseShortcutKeys(raw: string): string[] {
  const keys: string[] = [];
  let rest = raw.trim();
  while (rest.length > 0 && APPLE_MODS.has(rest[0] ?? "")) {
    const mod = rest[0];
    if (mod) keys.push(mod);
    rest = rest.slice(1);
  }
  if (!rest) return keys;
  if (rest === "+") {
    keys.push("+");
    return keys;
  }
  for (const part of rest.split("+")) {
    keys.push(part || "+");
  }
  return keys.filter((k, i, arr) => !(k === "+" && i > 0 && arr[i - 1] === "+"));
}

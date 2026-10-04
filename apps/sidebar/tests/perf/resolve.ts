// Lets Node run the renderer's plain modules straight from TypeScript (`node --import` this
// file): the bundler's aliases ($shared, $lib) and imports without an extension.
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SRC = resolve(import.meta.dirname, "../../src");
const ALIASES: [string, string][] = [
  ["$shared/", `${SRC}/shared/`],
  ["$lib/", `${SRC}/renderer/src/lib/`],
];

registerHooks({
  resolve(specifier, context, nextResolve) {
    const alias = ALIASES.find(([prefix]) => specifier.startsWith(prefix));
    const spec = alias ? pathToFileURL(alias[1] + specifier.slice(alias[0].length)).href : specifier;
    try {
      return nextResolve(spec, context);
    } catch (e) {
      if (!/^(\.\.?\/|file:)/.test(spec) || /\.[a-z]+$/.test(spec)) throw e;
      return nextResolve(`${spec}.ts`, context);
    }
  },
});

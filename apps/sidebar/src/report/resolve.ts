// Lets Node run the report (and the threads gateway) straight from the sidebar's TypeScript
// (`node --import` this file): the shared code imports its neighbors without an extension
// ("./model"), as the bundler allows, and Node needs one; and the renderer's own lists name the
// shared code by its alias ("$shared/model"). Everything else resolves as usual.
import { registerHooks } from "node:module";

const SHARED = new URL("../shared/", import.meta.url);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("$shared/")) return nextResolve(new URL(`${specifier.slice(8)}.ts`, SHARED).href, context);
    try {
      return nextResolve(specifier, context);
    } catch (e) {
      if (!/^\.\.?\//.test(specifier) || /\.[a-z]+$/.test(specifier)) throw e;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

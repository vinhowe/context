// Lets Node run the report straight from the sidebar's TypeScript (`node --import` this file):
// the shared code imports its neighbors without an extension ("./model"), as the bundler allows,
// and Node needs one. Only relative imports are helped; everything else resolves as usual.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (e) {
      if (!/^\.\.?\//.test(specifier) || /\.[a-z]+$/.test(specifier)) throw e;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

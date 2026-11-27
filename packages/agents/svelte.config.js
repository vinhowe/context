export default {
  compilerOptions: { runes: true },
  // shadcn-svelte's CLI reads aliases from here; Vite resolves $lib itself (vite.config.ts).
  kit: { alias: { $lib: "./src/lib" } },
};

// The repo's copy catalog, served by @context/dev-review's Vite plugin (electron.vite.config.ts).
declare module "virtual:copy-catalog" {
  export const initialCatalog: Record<
    string,
    { status: "draft" | "approved"; template?: string; variants?: Record<string, string> }
  >;
}

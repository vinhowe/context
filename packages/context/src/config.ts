/** Build-time configuration injected from gitignored `packages/context/local.config.json` (with safe local defaults). */
export interface ExtraSiteConfig {
  app: string;
  hosts: string[];
  match?: string | undefined;
}

declare const __CONTEXT_HUB_HTTP__: string | undefined;
declare const __CONTEXT_HUB_WS__: string | undefined;
declare const __CONTEXT_EXTRA_SITES__: ExtraSiteConfig[] | undefined;

export const HUB_HTTP_URL: string =
  typeof __CONTEXT_HUB_HTTP__ === "string" && __CONTEXT_HUB_HTTP__.length > 0
    ? __CONTEXT_HUB_HTTP__
    : "http://127.0.0.1:9330";

export const HUB_WS_URL: string =
  typeof __CONTEXT_HUB_WS__ === "string" && __CONTEXT_HUB_WS__.length > 0
    ? __CONTEXT_HUB_WS__
    : "ws://127.0.0.1:9330/sync";

export const EXTRA_SITES: readonly ExtraSiteConfig[] =
  typeof __CONTEXT_EXTRA_SITES__ !== "undefined" && Array.isArray(__CONTEXT_EXTRA_SITES__)
    ? __CONTEXT_EXTRA_SITES__
    : [];

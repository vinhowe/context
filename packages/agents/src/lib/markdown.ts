import { extractMathPlaceholders, restoreMathPlaceholders } from "@context/editor";
import { classifyMarkdownImageSource, markdownImageSourceFragment } from "@t3tools/client-runtime/markdown-images";
import DOMPurify from "dompurify";
import { Marked, type Token } from "marked";

import { ASSET_URI_RE } from "./issueAttachments";

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Web and mail links, and relative ones; any other scheme (`javascript:`, `data:`) stays text. */
const linkable = (href: string) => !/^\s*[a-z][a-z0-9+.-]*:/i.test(href) || /^\s*(https?|mailto):/i.test(href);

/** Direct image URIs allowed without server signing (never `javascript:` or `data:image/svg+xml`). */
const SAFE_DIRECT_IMAGE = /^(?:https?:\/\/|blob:|data:image\/(?:png|jpe?g|gif|webp|avif);base64,)/i;
/** Safe resolved targets for content-addressed `asset:<sha>.<ext>` citations. */
const SAFE_ASSET_IMAGE = /^(?:https?:\/\/|\/issues\/assets\/|blob:)/i;

export interface WorkspaceImageRef {
  readonly key: string;
  readonly path: string;
  readonly relative?: true;
}

export type ResolvedMarkdownImage =
  { readonly _tag: "Loading" } | { readonly _tag: "Failure" } | { readonly _tag: "Success"; readonly url: string };

export interface RenderMarkdownOptions {
  readonly workspaceRoot?: string | null | undefined;
  readonly resolveImage?: ((key: string) => ResolvedMarkdownImage | undefined) | undefined;
  readonly resolveAssetUrl?: ((address: string) => string | undefined) | undefined;
  readonly isFailedUrl?: ((url: string) => boolean) | undefined;
  readonly labels?: { readonly loading: string; readonly unavailable: string } | undefined;
}

const DEFAULT_LABELS = { loading: "Loading image…", unavailable: "Image unavailable" };

export function workspaceImageKey(path: string, relative?: true): string {
  return `${relative ? "r:" : "a:"}${path}`;
}

function normalizeDirectImageUrl(uri: string): string | null {
  const normalized = uri.startsWith("//") ? `https:${uri}` : uri;
  return SAFE_DIRECT_IMAGE.test(normalized) ? normalized : null;
}

function basenameOf(raw: string): string {
  const clean = raw.split(/[?#]/, 1)[0] ?? raw;
  return clean.split(/[\\/]/).filter(Boolean).at(-1) ?? raw;
}

function unavailableSpan(alt: string, fallbackName: string, prefix: string): string {
  const label = alt.trim() || basenameOf(fallbackName);
  const text = label ? `${prefix}: ${label}` : prefix;
  return `<span class="md-img-fallback" role="alert">${escapeHtml(text)}</span>`;
}

function renderImgTag(url: string, alt: string, title: string | null | undefined): string {
  const safeUrl = escapeHtml(url);
  const safeAlt = escapeHtml(alt);
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
  return `<img src="${safeUrl}" alt="${safeAlt}"${titleAttr} class="md-img" loading="lazy" decoding="async" data-lightbox-src="${safeUrl}" data-lightbox-alt="${safeAlt}">`;
}

interface ImageToken {
  readonly href: string;
  readonly title: string | null;
  readonly text: string;
}

function renderDirectImage(token: ImageToken, uri: string, options: RenderMarkdownOptions | undefined): string {
  const labels = options?.labels ?? DEFAULT_LABELS;
  const safe = normalizeDirectImageUrl(uri);
  if (!safe || options?.isFailedUrl?.(safe)) return unavailableSpan(token.text, token.href, labels.unavailable);
  return renderImgTag(safe, token.text, token.title);
}

function loadingSpan(alt: string, fallbackName: string, prefix: string): string {
  const hint = alt.trim() || basenameOf(fallbackName);
  const text = hint ? `${prefix} (${hint})` : prefix;
  return `<span class="md-img-loading" role="status">${escapeHtml(text)}</span>`;
}

function renderWorkspaceImage(
  token: ImageToken,
  file: { readonly path: string; readonly relative?: true },
  options: RenderMarkdownOptions,
): string {
  const labels = options.labels ?? DEFAULT_LABELS;
  const state = options.resolveImage?.(workspaceImageKey(file.path, file.relative));
  if (state?._tag === "Failure") return unavailableSpan(token.text, file.path, labels.unavailable);
  if (state?._tag !== "Success") return loadingSpan(token.text, file.path, labels.loading);
  const url = state.url + markdownImageSourceFragment(token.href);
  if (options.isFailedUrl?.(url)) return unavailableSpan(token.text, file.path, labels.unavailable);
  return renderImgTag(url, token.text, token.title);
}

function renderAssetImage(token: ImageToken, options: RenderMarkdownOptions): string {
  const labels = options.labels ?? DEFAULT_LABELS;
  const resolved = options.resolveAssetUrl?.(token.href);
  if (!resolved || !SAFE_ASSET_IMAGE.test(resolved) || options.isFailedUrl?.(resolved)) {
    return unavailableSpan(token.text, token.href, labels.unavailable);
  }
  return renderImgTag(resolved, token.text, token.title);
}

function renderMarkdownImage(token: ImageToken, options: RenderMarkdownOptions = {}): string {
  if (ASSET_URI_RE.test(token.href.trim())) return renderAssetImage(token, options);
  const source = classifyMarkdownImageSource(token.href, options.workspaceRoot);
  if (source._tag === "Direct") return renderDirectImage(token, source.uri, options);
  if (source._tag === "WorkspaceFile") return renderWorkspaceImage(token, source, options);
  const labels = options.labels ?? DEFAULT_LABELS;
  return unavailableSpan(token.text, token.href, labels.unavailable);
}

const lexerMarked = new Marked({ gfm: true, breaks: false });

/** Unique workspace/host image references embedded in markdown, for reactive signed-URL resolution. */
export function extractMarkdownWorkspaceImages(
  source: string,
  workspaceRoot?: string | null,
): readonly WorkspaceImageRef[] {
  if (!source.includes("![")) return [];
  const found = new Map<string, WorkspaceImageRef>();
  const tokens = lexerMarked.lexer(source);
  void lexerMarked.walkTokens(tokens, (token: Token) => {
    if (token.type !== "image" || typeof token.href !== "string") return;
    const classified = classifyMarkdownImageSource(token.href, workspaceRoot);
    if (classified._tag !== "WorkspaceFile") return;
    const key = workspaceImageKey(classified.path, classified.relative);
    if (!found.has(key)) {
      found.set(
        key,
        classified.relative ? { key, path: classified.path, relative: true } : { key, path: classified.path },
      );
    }
  });
  return [...found.values()];
}

// A second layer, as the sidebar has (md.ts). DOMPurify drops target="_blank" and custom attrs unless kept.
const KEEP = {
  ADD_ATTR: ["target", "loading", "decoding", "data-lightbox-src", "data-lightbox-alt", "role"],
};

/**
 * Agent markdown to HTML. Raw HTML in the source is shown as text, never rendered, and the result
 * is sanitized: a `javascript:` link from an agent must never run, least of all in the desktop app.
 */
export function renderMarkdown(source: string, options?: RenderMarkdownOptions): string {
  const parser = new Marked({
    gfm: true,
    breaks: false,
    renderer: {
      html: ({ text }) => escapeHtml(text),
      link: ({ href, text }) =>
        linkable(href) ? `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">${text}</a>` : text,
      image: (token) => renderMarkdownImage(token, options),
    },
  });
  const { text: withoutMath, tokens } = extractMathPlaceholders(source);
  const parsed = parser.parse(withoutMath, { async: false });
  const html = restoreMathPlaceholders(parsed, tokens);
  // Outside a browser (the tests) there's no DOM to sanitize with; the renderer above still holds.
  return DOMPurify.isSupported ? DOMPurify.sanitize(html, KEEP) : html;
}

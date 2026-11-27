/**
 * This workspace patches `@replit/codemirror-vim-core` for the web app's composer, and the patched
 * core calls these hooks on CodeMirror, which only the web app's adapter defines. Without them
 * every delete, yank and `"+` paste throws.
 */
import { CodeMirror } from "@replit/codemirror-vim";

const hooks = CodeMirror as unknown as Record<string, unknown>;

/** The clipboard API exists only in a secure context. */
const clipboard = window.isSecureContext ? navigator.clipboard : undefined;
const ignore = () => undefined;

hooks.rememberRegisterText ??= ignore;
hooks.writeClipboard ??= (text: string) => {
  clipboard?.writeText(text).catch(ignore);
};
hooks.readClipboard ??= (): Promise<string> => clipboard?.readText().catch(() => "") ?? Promise.resolve("");

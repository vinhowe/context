<script lang="ts" module>
  import { SvelteSet } from "svelte/reactivity";

  /** Unsent text per thread, kept while the page is open so switching threads loses nothing. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain storage: nothing reads it reactively
  const drafts = new Map<string, string>();
  /** Threads with a send in flight; outlives the component, so a remount cannot send twice. */
  const sending = new SvelteSet<string>();
</script>

<script lang="ts">
  import { untrack } from "svelte";

  import CornerDownLeft from "@lucide/svelte/icons/corner-down-left";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";

  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { copy, type Text as Shown } from "../lib/copy";
  import type { EditorControls } from "../keys/nav.svelte";
  import Editor from "./Editor.svelte";
  import Text from "./Text.svelte";

  const {
    draftKey,
    placeholder,
    onSend,
    disabled = false,
    initialText,
  }: {
    draftKey: string;
    placeholder: Shown;
    onSend: (text: string) => Promise<unknown>;
    disabled?: boolean | undefined;
    initialText?: string | undefined;
  } = $props();

  const startText = untrack(() => {
    if (initialText !== undefined) {
      if (initialText.trim()) drafts.set(draftKey, initialText);
      else drafts.delete(draftKey);
      return initialText;
    }
    return drafts.get(draftKey) ?? "";
  });

  let editor: EditorControls | undefined;
  let error = $state<string | null>(null);
  let empty = $state(startText.trim() === "");

  /** Resolves true once sent, which removes the sent text from the editor. */
  async function send(text: string): Promise<boolean> {
    const message = text.trim();
    const key = draftKey;
    if (message.length === 0 || sending.has(key) || disabled) return false;
    sending.add(key);
    error = null;
    try {
      await onSend(message);
      // Keep anything typed after Enter, even if this composer is gone by now.
      const draft = drafts.get(key) ?? "";
      const rest = draft.startsWith(text) ? draft.slice(text.length) : draft;
      if (rest.trim() === "") drafts.delete(key);
      else drafts.set(key, rest);
      return true;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      return false;
    } finally {
      sending.delete(key);
    }
  }

  function change(text: string) {
    empty = text.trim() === "";
    if (empty) drafts.delete(draftKey);
    else drafts.set(draftKey, text);
  }
</script>

<div class="shrink-0 border-t" data-composer>
  <div class="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-6 py-3">
    {#if error}<p class="text-destructive">{error}</p>{/if}
    <div class="flex items-end gap-2">
      <div class="min-w-0 flex-1">
        <Editor
          onready={(controls: EditorControls) => (editor = controls)}
          composer
          initial={startText}
          {placeholder}
          onChange={change}
          onSubmit={send}
        />
      </div>
      <Button
        size="lg"
        tabindex={-1}
        disabled={sending.has(draftKey) || disabled || empty}
        onclick={() => editor?.submitNow()}
      >
        {#if sending.has(draftKey)}<LoaderCircle class="animate-spin" /><Text
            text={copy("agents.composer.sending")}
          />{:else}<CornerDownLeft /><Text text={copy("agents.composer.send")} /><Kbd
            class="bg-primary-foreground/15 text-primary-foreground"
          >
            Cmd+Enter
          </Kbd>{/if}
      </Button>
    </div>
  </div>
</div>

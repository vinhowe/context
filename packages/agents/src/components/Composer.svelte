<script lang="ts" module>
  import { SvelteSet } from "svelte/reactivity";

  /** Threads with a send in flight; outlives the component, so a remount cannot send twice. */
  const sending = new SvelteSet<string>();
</script>

<script lang="ts">
  import type { EditorView } from "@codemirror/view";
  import type { Issue } from "@context/issues/core";
  import { untrack } from "svelte";

  import CornerDownLeft from "@lucide/svelte/icons/corner-down-left";
  import CornerUpRight from "@lucide/svelte/icons/corner-up-right";
  import ListPlus from "@lucide/svelte/icons/list-plus";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";

  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { copy, type Text as Shown } from "../lib/copy";
  import { deleteComposerDraft, getComposerDraft, setComposerDraft } from "../lib/drafts";
  import type { TextEdit } from "../lib/issueAttachments";
  import { mentionKeyAction } from "../lib/issueCommit";
  import { IssueRefController } from "../lib/issueRefController.svelte";
  import type { EditorControls } from "../keys/nav.svelte";
  import Editor from "./Editor.svelte";
  import IssueRefPicker from "./IssueRefPicker.svelte";
  import Text from "./Text.svelte";

  const {
    draftKey,
    placeholder,
    onSend,
    sendLabel,
    sendKind = "send",
    alternate,
    disabled = false,
    initialText,
  }: {
    draftKey: string;
    placeholder: Shown;
    onSend: (text: string) => Promise<unknown>;
    sendLabel?: Shown | undefined;
    sendKind?: "send" | "queue" | "steer" | undefined;
    alternate?:
      | {
          readonly label: Shown;
          readonly kind?: "queue" | "steer" | undefined;
          readonly onSend: (text: string) => Promise<unknown>;
        }
      | undefined;
    disabled?: boolean | undefined;
    initialText?: string | undefined;
  } = $props();

  const startText = untrack(() => {
    const saved = getComposerDraft(draftKey);
    if (saved) return saved;
    if (initialText !== undefined) {
      setComposerDraft(draftKey, initialText);
      return initialText;
    }
    return "";
  });

  let editor: EditorControls | undefined;
  let editorView: EditorView | undefined;
  let editorWrapEl: HTMLDivElement | undefined = $state();
  let error = $state<string | null>(null);
  let empty = $state(startText.trim() === "");

  const primaryLabel = $derived(sendLabel ?? copy("agents.composer.send"));
  const busy = $derived(sending.has(draftKey));

  const issueRefs = new IssueRefController({
    getView: () => editorView,
    getWrap: () => editorWrapEl,
    applyEdit: applyEditorEdit,
    aboveDefault: true,
  });

  function applyEditorEdit(edit: TextEdit): void {
    if (!editorView) return;
    editorView.dispatch({
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      selection: { anchor: edit.anchor },
    });
    change(editorView.state.doc.toString());
    editorView.focus();
  }

  function handleRefKey(event: KeyboardEvent): void {
    if (!issueRefs.isOpen) return;
    const action = mentionKeyAction(event);
    if (action === "pass") return;
    event.preventDefault();
    event.stopPropagation();
    issueRefs.applyKey(action);
  }

  $effect(() => {
    const wrap = editorWrapEl;
    if (!wrap) return;
    wrap.addEventListener("keydown", handleRefKey, true);
    return () => wrap.removeEventListener("keydown", handleRefKey, true);
  });

  $effect(() => issueRefs.syncLive());

  /** Resolves true once sent, which removes the sent text from the editor. */
  async function dispatchText(text: string, runner: (message: string) => Promise<unknown>): Promise<boolean> {
    const message = text.trim();
    const key = draftKey;
    if (message.length === 0 || sending.has(key) || disabled) return false;
    sending.add(key);
    error = null;
    try {
      await runner(message);
      // Keep anything typed after submitting, even if this composer is gone by now.
      const draft = getComposerDraft(key);
      const rest = draft.startsWith(text) ? draft.slice(text.length) : draft;
      if (rest.trim() === "") deleteComposerDraft(key);
      else setComposerDraft(key, rest);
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
    setComposerDraft(draftKey, text);
  }
</script>

<div class="shrink-0 border-t" data-composer>
  <div class="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-1.5 px-4 py-2.5 sm:px-6 sm:py-3">
    {#if error}<p class="text-destructive">{error}</p>{/if}
    <div class="relative" bind:this={editorWrapEl}>
      <Editor
        onready={(controls: EditorControls) => (editor = controls)}
        onViewReady={(v: EditorView) => (editorView = v)}
        extraExtensions={issueRefs.extensions}
        composer
        initial={startText}
        {placeholder}
        onChange={change}
        onSubmit={(text: string) => dispatchText(text, onSend)}
        onAlternateSubmit={alternate ? (text: string) => dispatchText(text, alternate.onSend) : undefined}
      />
      {#if issueRefs.active}
        <IssueRefPicker
          candidates={issueRefs.candidates}
          index={issueRefs.index}
          position={issueRefs.position}
          onHover={(next: number) => (issueRefs.index = next)}
          onSelect={(issue: Issue) => issueRefs.pick(issue)}
        />
      {/if}
    </div>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="flex items-center gap-1 text-[0.6875rem] text-muted-foreground">
        <Kbd>Enter</Kbd><Text text={copy("agents.composer.newline_hint")} />
      </span>
      <div class="flex flex-wrap items-center gap-1.5">
        {#if alternate}
          <Button
            variant="outline"
            size="sm"
            tabindex={-1}
            data-action={alternate.kind ?? "steer"}
            disabled={busy || disabled || empty}
            onclick={() => editor?.submitNow(true)}
          >
            {#if alternate.kind === "queue"}<ListPlus />{:else}<CornerUpRight />{/if}<Text text={alternate.label} /><Kbd
              class="hidden @[32rem]:inline-flex"
            >
              Cmd+Shift+Enter
            </Kbd>
          </Button>
        {/if}
        <Button
          size="sm"
          tabindex={-1}
          data-action={sendKind}
          disabled={busy || disabled || empty}
          onclick={() => editor?.submitNow(false)}
        >
          {#if busy}<LoaderCircle class="animate-spin" /><Text
              text={copy("agents.composer.sending")}
            />{:else if sendKind === "queue"}<ListPlus /><Text text={primaryLabel} /><Kbd
              class="hidden bg-primary-foreground/15 text-primary-foreground @[32rem]:inline-flex"
            >
              Cmd+Enter
            </Kbd>{:else if sendKind === "steer"}<CornerUpRight /><Text text={primaryLabel} /><Kbd
              class="hidden bg-primary-foreground/15 text-primary-foreground @[32rem]:inline-flex"
            >
              Cmd+Enter
            </Kbd>{:else}<CornerDownLeft /><Text text={primaryLabel} /><Kbd
              class="hidden bg-primary-foreground/15 text-primary-foreground @[32rem]:inline-flex"
            >
              Cmd+Enter
            </Kbd>{/if}
        </Button>
      </div>
    </div>
  </div>
</div>

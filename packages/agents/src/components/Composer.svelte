<script lang="ts" module>
  import { SvelteSet } from "svelte/reactivity";

  /** Threads with a send in flight; outlives the component, so a remount cannot send twice. */
  const sending = new SvelteSet<string>();
</script>

<script lang="ts">
  import type { EditorView } from "@codemirror/view";
  import { onDestroy, untrack } from "svelte";

  import { Button, Icon, Kbd, Tooltip, cn, watch } from "@context/ui";
  import {
    acquireComposerAttachments,
    composerSendReadiness,
    releaseEmptyComposerAttachments,
  } from "../lib/composerAttachments.svelte";
  import { createComposerMentionPopups } from "../lib/composerPopups.svelte";
  import { copy, plain, type Text as Shown } from "../lib/copy";
  import {
    deleteComposerDraft,
    flushComposerDrafts,
    getComposerDraft,
    scheduleComposerDraft,
    setComposerDraft,
  } from "../lib/drafts";
  import { clipboardFiles, hasDraggedFiles } from "../lib/editorHelpers";
  import { attachPopupKeydown, createIssueRefPopup, dispatchTextEdit } from "../lib/editorPopup.svelte";
  import {
    connectionPhase,
    connectionRetryable,
    nudgeEnvironmentIfDisconnected,
    retryEnvironment,
  } from "../lib/machines";
  import type { ChatAttachment, EnvironmentId, ServerProvider } from "../lib/t3";
  import type { EditorControls } from "../keys/nav.svelte";
  import ComposerAttachmentStrip from "./ComposerAttachmentStrip.svelte";
  import ComposerMentionPickers from "./ComposerMentionPickers.svelte";
  import Editor from "./Editor.svelte";
  import IssueRefPicker from "./IssueRefPicker.svelte";
  import Text from "./Text.svelte";

  type SendRunner = (text: string, attachments: readonly ChatAttachment[]) => Promise<unknown>;

  const {
    environmentId,
    workspaceRoot = null,
    provider,
    draftKey,
    placeholder,
    onSend,
    sendLabel,
    sendKind = "send",
    alternate,
    onStop,
    disabled = false,
    paneActive = true,
    initialText,
  }: {
    environmentId: EnvironmentId;
    workspaceRoot?: string | null | undefined;
    provider?: ServerProvider | undefined;
    draftKey: string;
    placeholder: Shown;
    onSend: SendRunner;
    sendLabel?: Shown | undefined;
    sendKind?: "send" | "queue" | "steer" | undefined;
    alternate?:
      | {
          readonly label: Shown;
          readonly kind?: "queue" | "steer" | undefined;
          readonly onSend: SendRunner;
        }
      | undefined;
    onStop?: (() => void) | undefined;
    disabled?: boolean | undefined;
    paneActive?: boolean | undefined;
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

  let activeDraftKey = untrack(() => draftKey);
  let attachments = $state(untrack(() => acquireComposerAttachments(draftKey, environmentId)));
  let editor: EditorControls | undefined;
  let editorView: EditorView | undefined;
  let editorWrapEl: HTMLDivElement | undefined = $state();
  let fileInputEl: HTMLInputElement | undefined = $state();
  let error = $state<string | null>(null);
  let errorFromDisconnect = $state(false);
  let textValue = $state(startText);
  let dragDepth = $state(0);

  const envPhase = $derived(connectionPhase(environmentId));
  const showReconnect = $derived(envPhase !== "connected" && (connectionRetryable(envPhase) || errorFromDisconnect));
  const primaryLabel = $derived(sendLabel ?? copy("agents.composer.send"));
  const busy = $derived(sending.has(draftKey));
  const readiness = $derived(composerSendReadiness(textValue, attachments.items));
  const failedAttachmentError = $derived(
    attachments.items.find((item) => item.status === "failed" && item.error !== null)?.error ?? null,
  );
  const displayError = $derived(error ?? attachments.intakeError ?? failedAttachmentError);

  const applyEdit = (edit: Parameters<typeof dispatchTextEdit>[1]) => {
    if (editorView) dispatchTextEdit(editorView, edit, change);
  };

  const issueRefs = createIssueRefPopup({
    getView: () => editorView,
    getWrap: () => editorWrapEl,
    applyEdit,
    aboveDefault: true,
  });

  const mentions = createComposerMentionPopups({
    getEnvironmentId: () => environmentId,
    getWorkspaceRoot: () => workspaceRoot,
    getProvider: () => provider,
    getView: () => editorView,
    getWrap: () => editorWrapEl,
    applyEdit,
  });

  const editorExtensions = [...issueRefs.extensions, ...mentions.extensions];

  $effect(() => attachPopupKeydown(editorWrapEl, [issueRefs.popup, mentions.files, mentions.slash, mentions.skills]));
  $effect(() => issueRefs.syncLive());
  watch(
    () => mentions.files.active?.query ?? "",
    (query) => mentions.syncFileQuery(query),
  );
  watch(
    () => draftKey,
    (nextKey) => {
      if (nextKey === activeDraftKey) return;
      releaseEmptyComposerAttachments(activeDraftKey);
      activeDraftKey = nextKey;
      attachments = acquireComposerAttachments(nextKey, environmentId);
    },
  );
  watch(
    () => environmentId,
    (nextEnvId) => attachments.setEnvironment(nextEnvId),
  );
  watch(
    () => envPhase === "connected",
    (connected) => {
      if (connected && errorFromDisconnect) {
        error = null;
        errorFromDisconnect = false;
      }
    },
  );
  onDestroy(() => {
    flushComposerDrafts();
    releaseEmptyComposerAttachments(draftKey);
    mentions.dispose();
  });

  /** Resolves true once sent, which removes the sent text and clears sent attachments. */
  async function dispatchText(text: string, runner: SendRunner): Promise<boolean> {
    const message = text.trim();
    const key = draftKey;
    const status = composerSendReadiness(message, attachments.items);
    if (!status.canSend || sending.has(key) || disabled) return false;
    const readyAttachments = attachments.takeReady();
    sending.add(key);
    error = null;
    errorFromDisconnect = false;
    try {
      await runner(message, readyAttachments);
      attachments.clearAfterSend();
      releaseEmptyComposerAttachments(key);
      // Keep anything typed after submitting, even if this composer is gone by now.
      const draft = getComposerDraft(key);
      const rest = draft.startsWith(text) ? draft.slice(text.length) : draft;
      if (rest.trim() === "") deleteComposerDraft(key);
      else setComposerDraft(key, rest);
      return true;
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : String(cause);
      error = msg;
      const disconnected = envPhase !== "connected" || /\bnot connected\b/i.test(msg);
      errorFromDisconnect = disconnected;
      if (disconnected) nudgeEnvironmentIfDisconnected(environmentId);
      return false;
    } finally {
      sending.delete(key);
    }
  }

  function change(text: string) {
    textValue = text;
    scheduleComposerDraft(draftKey, text);
  }

  function onFileInputChange(event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement) || !input.files || input.files.length === 0) return;
    attachments.addFiles([...input.files]);
    input.value = "";
  }

  function onDragEnter(event: DragEvent): void {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth += 1;
  }

  function onDragOver(event: DragEvent): void {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
  }

  function onDragLeave(event: DragEvent): void {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    dragDepth = Math.max(0, dragDepth - 1);
  }

  function onDrop(event: DragEvent): void {
    dragDepth = 0;
    if (event.defaultPrevented) return;
    const files = clipboardFiles(event.dataTransfer);
    if (files.length === 0) return;
    event.preventDefault();
    attachments.addFiles(files);
  }
</script>

<div
  class={cn("shrink-0 border-t transition-colors", dragDepth > 0 && "bg-muted/30 ring-2 ring-ring/40 ring-inset")}
  role="region"
  data-composer
  ondragenter={onDragEnter}
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
>
  <div class="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-1.5 px-4 py-2.5 sm:px-6 sm:py-3">
    {#if displayError}
      <div class="flex items-center justify-between gap-2">
        <p class="text-xs text-destructive">{displayError}</p>
        {#if showReconnect}
          <Button
            variant="outline"
            size="sm"
            tabindex={-1}
            class="h-6 shrink-0 px-2 text-2xs"
            onclick={() => void retryEnvironment(environmentId)}
          >
            <Icon name="rotate-cw" class="size-3" />
            <Text text={copy("agents.providers.auth_retry_connect")} />
          </Button>
        {/if}
      </div>
    {/if}
    <ComposerAttachmentStrip
      items={attachments.items}
      onRemove={(id: string) => attachments.remove(id)}
      onRetry={(id: string) => attachments.retry(id)}
    />
    <div class="relative" bind:this={editorWrapEl}>
      <Editor
        onready={(controls: EditorControls) => (editor = controls)}
        onViewReady={(v: EditorView) => (editorView = v)}
        extraExtensions={editorExtensions}
        composer
        {paneActive}
        initial={startText}
        {placeholder}
        onChange={change}
        onPasteFiles={(files: readonly File[]) => attachments.addFiles(files)}
        onSubmit={(text: string) => dispatchText(text, onSend)}
        onAlternateSubmit={alternate ? (text: string) => dispatchText(text, alternate.onSend) : undefined}
      />
      {#if issueRefs.popup.isOpen}
        <IssueRefPicker popup={issueRefs.popup} />
      {:else}
        <ComposerMentionPickers popups={mentions} />
      {/if}
    </div>
    <input
      bind:this={fileInputEl}
      type="file"
      multiple
      class="hidden"
      tabindex={-1}
      aria-hidden="true"
      onchange={onFileInputChange}
    />
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <Tooltip label={plain(copy("agents.composer.attach_label"))} side="top" align="start">
          <Button
            variant="ghost"
            size="icon-sm"
            tabindex={-1}
            data-action="attach-file"
            aria-label={plain(copy("agents.composer.attach_label"))}
            {disabled}
            onclick={() => fileInputEl?.click()}
          >
            <Icon name="paperclip" />
          </Button>
        </Tooltip>
        <span class="flex items-center gap-1 text-2xs text-muted-foreground">
          <Kbd>Enter</Kbd><Text text={copy("agents.composer.newline_hint")} />
        </span>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        {#if onStop}
          <Button variant="destructive" size="sm" tabindex={-1} data-action="stop" onclick={onStop}>
            <Icon name="square" /><Text text={copy("agents.thread.stop")} /><Kbd>Ctrl+C</Kbd>
          </Button>
        {/if}
        {#if alternate}
          <Button
            variant="outline"
            size="sm"
            tabindex={-1}
            data-action={alternate.kind ?? "steer"}
            disabled={busy || disabled || !readiness.canSend}
            onclick={() => editor?.submitNow(true)}
          >
            {#if alternate.kind === "queue"}<Icon name="list-plus" />{:else}<Icon name="corner-up-right" />{/if}<Text
              text={alternate.label}
            /><Kbd class="hidden @[32rem]:inline-flex">Cmd+Shift+Enter</Kbd>
          </Button>
        {/if}
        <Button
          size="sm"
          tabindex={-1}
          data-action={sendKind}
          disabled={busy || disabled || !readiness.canSend}
          onclick={() => editor?.submitNow(false)}
        >
          {#if busy}<Icon name="loader" class="animate-spin motion-reduce:animate-none" /><Text
              text={copy("agents.composer.sending")}
            />{:else if sendKind === "queue"}<Icon name="list-plus" /><Text text={primaryLabel} /><Kbd
              class="hidden @[32rem]:inline-flex"
            >
              Cmd+Enter
            </Kbd>{:else if sendKind === "steer"}<Icon name="corner-up-right" /><Text text={primaryLabel} /><Kbd
              class="hidden @[32rem]:inline-flex"
            >
              Cmd+Enter
            </Kbd>{:else}<Icon name="corner-down-left" /><Text text={primaryLabel} /><Kbd
              class="hidden @[32rem]:inline-flex"
            >
              Cmd+Enter
            </Kbd>{/if}
        </Button>
      </div>
    </div>
  </div>
</div>

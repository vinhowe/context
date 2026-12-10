<script lang="ts">
  import { Button, Icon, Tooltip, cn, watch } from "@context/ui";
  import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
  import { onDestroy } from "svelte";
  import { SvelteMap } from "svelte/reactivity";

  import { nav, type EditorControls } from "../keys/nav.svelte";
  import { ComposerAttachmentsController } from "../lib/composerAttachments.svelte";
  import { copy, plain } from "../lib/copy";
  import { collectQuestionAttachments, questionAttachmentDraftMeta, type RequestNavEntry } from "../lib/requestCards";
  import { buildPendingUserInputAnswers, type PendingUserInputDraftAnswer, type pendingRequests } from "../lib/t3";
  import { answerUserInput } from "../lib/t3Requests";
  import ComposerAttachmentStrip from "./ComposerAttachmentStrip.svelte";
  import Editor from "./Editor.svelte";
  import Text from "./Text.svelte";

  type UserInputRequest = ReturnType<typeof pendingRequests>["userInputs"][number];

  const {
    environmentId,
    threadId,
    input,
    cursor,
    active,
    answering,
    onRegister,
    onFail,
  }: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
    input: UserInputRequest;
    cursor: string | null;
    active: boolean;
    answering: Set<string>;
    onRegister: (key: string, entries: readonly RequestNavEntry[]) => () => void;
    onFail: (cause: unknown) => void;
  } = $props();

  const drafts = $state<Record<string, PendingUserInputDraftAnswer>>({});
  const editors: Record<string, EditorControls | undefined> = {};
  const fileInputs: Record<string, HTMLInputElement | undefined> = {};
  const attachmentsByQuestion = new SvelteMap<string, ComposerAttachmentsController>();

  function attachmentCtrl(questionId: string): ComposerAttachmentsController {
    let ctrl = attachmentsByQuestion.get(questionId);
    if (!ctrl) {
      ctrl = new ComposerAttachmentsController(environmentId);
      attachmentsByQuestion.set(questionId, ctrl);
    }
    return ctrl;
  }

  watch(
    () => environmentId,
    (nextEnvId) => {
      for (const ctrl of attachmentsByQuestion.values()) ctrl.setEnvironment(nextEnvId);
    },
  );

  onDestroy(() => {
    for (const ctrl of attachmentsByQuestion.values()) ctrl.dispose();
    attachmentsByQuestion.clear();
  });

  function customId(questionId: string) {
    return `${input.requestId}|${questionId}|custom`;
  }

  function attachId(questionId: string) {
    return `${input.requestId}|${questionId}|attach`;
  }

  const sendId = $derived(`${input.requestId}|send`);

  const mergedDrafts = $derived.by(() => {
    const next: Record<string, PendingUserInputDraftAnswer> = {};
    for (const question of input.questions) {
      const ctrl = attachmentsByQuestion.get(question.id);
      const meta = questionAttachmentDraftMeta(ctrl?.items ?? []);
      next[question.id] = { ...drafts[question.id], ...meta };
    }
    return next;
  });

  const ready = $derived(buildPendingUserInputAnswers(input.questions, mergedDrafts) !== null);

  function cursorRing(id: string) {
    if (id !== cursor) return "";
    return cn("outline-2 outline-offset-2", active ? "outline-ring" : "outline-border");
  }

  function choose(questionId: string, value: string, multi: boolean) {
    const current = drafts[questionId]?.selectedOptionValues ?? [];
    const selected = multi
      ? current.includes(value)
        ? current.filter((entry) => entry !== value)
        : [...current, value]
      : [value];
    drafts[questionId] = { ...drafts[questionId], selectedOptionValues: selected };
  }

  function onFilePicked(questionId: string, event: Event) {
    const el = event.currentTarget as HTMLInputElement;
    if (el.files && el.files.length > 0) {
      attachmentCtrl(questionId).addFiles([...el.files]);
      el.value = "";
    }
  }

  function onPaste(questionId: string, event: ClipboardEvent) {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    attachmentCtrl(questionId).addFiles(files);
  }

  function onDrop(questionId: string, event: DragEvent) {
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    attachmentCtrl(questionId).addFiles(files);
  }

  function send() {
    const answers = buildPendingUserInputAnswers(input.questions, mergedDrafts);
    if (answers === null) {
      nav.message = copy("agents.requests.answer_all");
      return;
    }
    const requestId: RuntimeRequestId = input.requestId;
    if (answering.has(requestId)) return;
    const readyMap: Record<string, ReturnType<ComposerAttachmentsController["takeReady"]>> = {};
    for (const question of input.questions) {
      const ctrl = attachmentsByQuestion.get(question.id);
      if (ctrl) readyMap[question.id] = ctrl.takeReady();
    }
    const attachmentsByQuestionId = collectQuestionAttachments(readyMap);
    answering.add(requestId);
    answerUserInput(environmentId, { threadId, requestId, answers, attachmentsByQuestionId })
      .then(() => {
        for (const ctrl of attachmentsByQuestion.values()) ctrl.clearAfterSend();
      })
      .catch((cause: unknown) => {
        answering.delete(requestId);
        onFail(cause);
      });
  }

  const navEntries = $derived<readonly RequestNavEntry[]>([
    ...input.questions.flatMap((question) => [
      ...question.options.map((option) => ({
        id: `${input.requestId}|${question.id}|${option.value ?? option.label}`,
        activate: () => choose(question.id, option.value ?? option.label, question.multiSelect),
      })),
      ...(question.allowCustomAnswer === false
        ? []
        : [
            { id: customId(question.id), activate: () => editors[customId(question.id)]?.enter() },
            { id: attachId(question.id), activate: () => fileInputs[question.id]?.click() },
          ]),
    ]),
    { id: sendId, activate: send },
  ]);

  watch(
    () => navEntries,
    (entries) => onRegister(`userInput:${input.requestId}`, entries),
  );
</script>

<section class="overflow-hidden rounded-panel border border-warning/50 bg-warning/5" data-request-kind="user_input">
  <div
    class="flex h-7 items-center gap-1.5 border-b border-warning/30 px-3 text-3xs font-medium tracking-wider text-warning uppercase"
  >
    <Icon name="message-question" class="size-3.5" /><Text text={copy("agents.requests.question")} />
  </div>
  <div class="flex flex-col gap-3 px-3 py-2">
    {#each input.questions as question (question.id)}
      {@const ctrl = attachmentsByQuestion.get(question.id)}
      <div class="flex flex-col gap-1.5">
        <div class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
          {question.header}
        </div>
        <p class="text-xs">{question.question}</p>
        <div class="flex flex-wrap gap-1.5">
          {#each question.options as option (option.label)}
            {@const value = option.value ?? option.label}
            {@const id = `${input.requestId}|${question.id}|${value}`}
            {@const chosen = drafts[question.id]?.selectedOptionValues?.includes(value)}
            <Tooltip label={option.description} disabled={!option.description} side="top">
              <Button
                size="sm"
                variant={chosen ? "secondary" : "outline"}
                class={cn(chosen && "border-foreground/40", cursorRing(id))}
                data-cursor={id === cursor || undefined}
                tabindex={-1}
                onpointerdown={() => nav.point("requests", id)}
                onclick={() => choose(question.id, value, question.multiSelect)}
              >
                {#if chosen}<Icon name="check" />{/if}{option.label}
              </Button>
            </Tooltip>
          {/each}
        </div>
        {#if question.allowCustomAnswer !== false}
          {@const id = customId(question.id)}
          {@const attBtnId = attachId(question.id)}
          <div
            class="flex flex-col gap-1.5"
            role="group"
            onpaste={(event) => onPaste(question.id, event)}
            ondragover={(event) => event.preventDefault()}
            ondrop={(event) => onDrop(question.id, event)}
          >
            <div class="flex items-start gap-1.5">
              <div
                class={cn("min-w-0 flex-1", cursorRing(id))}
                data-cursor={id === cursor || undefined}
                role="group"
                onpointerdown={() => nav.point("requests", id)}
              >
                <Editor
                  onready={(controls: EditorControls) => (editors[id] = controls)}
                  singleLine
                  initial={drafts[question.id]?.customAnswer ?? ""}
                  placeholder={copy("agents.requests.write_answer")}
                  onChange={(text: string) => (drafts[question.id] = { ...drafts[question.id], customAnswer: text })}
                  onSubmit={() => {
                    nav.leaveEditor();
                    nav.point("requests", sendId);
                    return false;
                  }}
                />
              </div>
              <input
                bind:this={fileInputs[question.id]}
                type="file"
                multiple
                class="hidden"
                onchange={(event) => onFilePicked(question.id, event)}
              />
              <Tooltip label={plain(copy("agents.requests.attach"))} side="top">
                <Button
                  size="sm"
                  variant="outline"
                  class={cursorRing(attBtnId)}
                  data-cursor={attBtnId === cursor || undefined}
                  tabindex={-1}
                  aria-label={plain(copy("agents.requests.attach"))}
                  data-action="question-attach"
                  onpointerdown={() => nav.point("requests", attBtnId)}
                  onclick={() => fileInputs[question.id]?.click()}
                >
                  <Icon name="paperclip" class="size-3.5" />
                </Button>
              </Tooltip>
            </div>
            {#if ctrl && ctrl.items.length > 0}
              <ComposerAttachmentStrip
                items={ctrl.items}
                onRemove={(localId: string) => ctrl.remove(localId)}
                onRetry={(localId: string) => ctrl.retry(localId)}
              />
            {/if}
            {#if ctrl?.intakeError}
              <p role="alert" class="text-2xs text-destructive">{ctrl.intakeError}</p>
            {/if}
          </div>
        {/if}
      </div>
    {/each}
    <div>
      <Button
        size="sm"
        class={cursorRing(sendId)}
        data-cursor={sendId === cursor || undefined}
        tabindex={-1}
        disabled={!ready || answering.has(input.requestId)}
        onpointerdown={() => nav.point("requests", sendId)}
        onclick={send}
      >
        <Icon name="send" /><Text text={copy("agents.requests.send")} />
      </Button>
    </div>
  </div>
</section>

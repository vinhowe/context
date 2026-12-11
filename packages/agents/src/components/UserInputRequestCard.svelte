<script lang="ts">
  import { Button, Icon, Tooltip, cn, watch } from "@context/ui";
  import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
  import { onDestroy } from "svelte";
  import { SvelteMap } from "svelte/reactivity";

  import { nav, type EditorControls } from "../keys/nav.svelte";
  import { ComposerAttachmentsController } from "../lib/composerAttachments.svelte";
  import { copy, plain } from "../lib/copy";
  import {
    collectQuestionAttachments,
    getRequestsContext,
    isRequestCursor,
    pillNavEntries,
    questionAttachmentDraftMeta,
    requestCursorRing,
    type RequestOptionPill,
  } from "../lib/requestCards";
  import { buildPendingUserInputAnswers, type PendingUserInputDraftAnswer, type pendingRequests } from "../lib/t3";
  import { answerUserInput } from "../lib/t3Requests";
  import ComposerAttachmentStrip from "./ComposerAttachmentStrip.svelte";
  import Editor from "./Editor.svelte";
  import RequestCard from "./RequestCard.svelte";
  import RequestOptionPills from "./RequestOptionPills.svelte";

  type UserInputRequest = ReturnType<typeof pendingRequests>["userInputs"][number];

  const {
    environmentId,
    threadId,
    input,
  }: { environmentId: EnvironmentId; threadId: ThreadId; input: UserInputRequest } = $props();

  const { answering, fail } = getRequestsContext();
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

  const sendId = $derived(`${input.requestId}|send`);
  const mergedDrafts = $derived.by(() => {
    const next: Record<string, PendingUserInputDraftAnswer> = {};
    for (const question of input.questions) {
      const ctrl = attachmentsByQuestion.get(question.id);
      next[question.id] = { ...drafts[question.id], ...questionAttachmentDraftMeta(ctrl?.items ?? []) };
    }
    return next;
  });
  const ready = $derived(buildPendingUserInputAnswers(input.questions, mergedDrafts) !== null);

  function choose(questionId: string, value: string, multi: boolean) {
    const current = drafts[questionId]?.selectedOptionValues ?? [];
    const selected = multi
      ? current.includes(value)
        ? current.filter((entry) => entry !== value)
        : [...current, value]
      : [value];
    drafts[questionId] = { ...drafts[questionId], selectedOptionValues: selected };
  }

  function addQuestionFiles(questionId: string, files: readonly File[], event?: Event) {
    if (files.length === 0) return;
    event?.preventDefault();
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
    answering.add(requestId);
    answerUserInput(environmentId, {
      threadId,
      requestId,
      answers,
      attachmentsByQuestionId: collectQuestionAttachments(readyMap),
    })
      .then(() => {
        for (const ctrl of attachmentsByQuestion.values()) ctrl.clearAfterSend();
      })
      .catch((cause: unknown) => {
        answering.delete(requestId);
        fail(cause);
      });
  }

  function pillsForQuestion(question: UserInputRequest["questions"][number]): readonly RequestOptionPill[] {
    return question.options.map((option) => {
      const value = option.value ?? option.label;
      return {
        key: option.label,
        entryId: `${input.requestId}|${question.id}|${value}`,
        label: option.label,
        selected: Boolean(drafts[question.id]?.selectedOptionValues?.includes(value)),
        tooltip: option.description,
        onSelect: () => choose(question.id, value, question.multiSelect),
      };
    });
  }
</script>

<RequestCard
  kind="user_input"
  icon="message-question"
  title={copy("agents.requests.question")}
  bodyClass="gap-3 py-2"
  actionsAlign="start"
  navKey={`userInput:${input.requestId}`}
  bodyNavEntries={input.questions.flatMap((question) => [
    ...pillNavEntries(pillsForQuestion(question)),
    ...(question.allowCustomAnswer === false
      ? []
      : [
          {
            id: `${input.requestId}|${question.id}|custom`,
            activate: () => editors[`${input.requestId}|${question.id}|custom`]?.enter(),
          },
          { id: `${input.requestId}|${question.id}|attach`, activate: () => fileInputs[question.id]?.click() },
        ]),
  ])}
  actions={[
    {
      id: sendId,
      label: copy("agents.requests.send"),
      icon: "send",
      disabled: !ready || answering.has(input.requestId),
      onClick: send,
    },
  ]}
>
  {#each input.questions as question (question.id)}
    {@const ctrl = attachmentsByQuestion.get(question.id)}
    <div class="flex flex-col gap-1.5">
      <div class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">{question.header}</div>
      <p class="text-xs">{question.question}</p>
      <RequestOptionPills items={pillsForQuestion(question)} />
      {#if question.allowCustomAnswer !== false}
        {@const id = `${input.requestId}|${question.id}|custom`}
        {@const attBtnId = `${input.requestId}|${question.id}|attach`}
        <div
          class="flex flex-col gap-1.5"
          role="group"
          onpaste={(event) => addQuestionFiles(question.id, [...(event.clipboardData?.files ?? [])], event)}
          ondragover={(event) => event.preventDefault()}
          ondrop={(event) => addQuestionFiles(question.id, [...(event.dataTransfer?.files ?? [])], event)}
        >
          <div class="flex items-start gap-1.5">
            <div
              class={cn("min-w-0 flex-1", requestCursorRing(id))}
              data-cursor={isRequestCursor(id)}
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
              onchange={(event) => {
                const el = event.currentTarget;
                if (el.files && el.files.length > 0) {
                  attachmentCtrl(question.id).addFiles([...el.files]);
                  el.value = "";
                }
              }}
            />
            <Tooltip label={plain(copy("agents.requests.attach"))} side="top">
              <Button
                size="sm"
                variant="outline"
                class={requestCursorRing(attBtnId)}
                data-cursor={isRequestCursor(attBtnId)}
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
</RequestCard>

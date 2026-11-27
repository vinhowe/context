<script lang="ts" module>
  import { SvelteSet } from "svelte/reactivity";

  /**
   * Requests answered but not yet gone from the server's state. A second answer is ignored, and
   * the set outlives the component so switching threads and back cannot answer twice.
   */
  const answering = new SvelteSet<string>();
</script>

<script lang="ts">
  import { nav, type EditorControls } from "../keys/nav.svelte";
  import { copy, plain, type Text as Shown } from "../lib/copy";
  import Text from "./Text.svelte";
  import {
    answerApproval,
    answerQuestions,
    buildPendingUserInputAnswers,
    type EnvironmentId,
    type PendingUserInputDraftAnswer,
    type pendingRequests,
    type ThreadId,
  } from "../lib/t3";
  import Check from "@lucide/svelte/icons/check";
  import MessageCircleQuestionMark from "@lucide/svelte/icons/message-circle-question-mark";
  import Send from "@lucide/svelte/icons/send";
  import ShieldAlert from "@lucide/svelte/icons/shield-alert";

  import { Button } from "../lib/components/ui/button";
  import { cn } from "../lib/utils";
  import Editor from "./Editor.svelte";

  const {
    environmentId,
    threadId,
    requests,
  }: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
    requests: ReturnType<typeof pendingRequests>;
  } = $props();

  type Approval = (typeof requests.approvals)[number];
  type Decision = NonNullable<Approval["options"]>[number]["decision"];

  /** Draft answers per question id, kept while the card is up. */
  const drafts = $state<Record<string, PendingUserInputDraftAnswer>>({});
  /** The custom-answer editors, by entry id. */
  const editors: Record<string, EditorControls | undefined> = {};

  const DEFAULT_OPTIONS: readonly { readonly decision: Decision; readonly label: Shown }[] = [
    { decision: "accept", label: copy("agents.requests.approve") },
    { decision: "decline", label: copy("agents.requests.decline") },
  ];

  /** Every control in screen order: what the cursor walks and Enter activates. */
  const entries = $derived([
    ...requests.approvals.flatMap((approval) =>
      (approval.options ?? DEFAULT_OPTIONS).map((option) => ({
        id: `${approval.requestId}|${option.decision}`,
        activate: () => answer(approval.requestId, option.decision),
      })),
    ),
    ...requests.userInputs.flatMap((input) => [
      ...input.questions.flatMap((question) => [
        ...question.options.map((option) => ({
          id: `${input.requestId}|${question.id}|${option.value ?? option.label}`,
          activate: () => choose(question.id, option.value ?? option.label, question.multiSelect),
        })),
        ...(question.allowCustomAnswer === false
          ? []
          : [
              {
                id: customId(input.requestId, question.id),
                activate: () => editors[customId(input.requestId, question.id)]?.enter(),
              },
            ]),
      ]),
      { id: sendId(input.requestId), activate: () => send(input) },
    ]),
  ]);
  const present = $derived(entries.length > 0);
  const cursor = $derived(nav.cursor("requests"));
  const active = $derived(nav.isActive("requests"));

  const label =
    "flex h-7 items-center gap-1.5 border-b border-amber-500/30 px-3 text-[0.625rem] font-medium tracking-wider text-amber-700 uppercase dark:text-amber-400";
  const detail = "max-h-48 overflow-auto border bg-muted/40 p-2 font-mono text-[0.6875rem]/relaxed whitespace-pre-wrap";

  /** The cursor's outline, strong while the keyboard is in the requests. */
  function cursorRing(id: string) {
    if (id !== cursor) return "";
    return cn("outline-2 outline-offset-2", active ? "outline-ring" : "outline-border");
  }

  function customId(requestId: string, questionId: string) {
    return `${requestId}|${questionId}|custom`;
  }

  function sendId(requestId: string) {
    return `${requestId}|send`;
  }

  function fail(cause: unknown) {
    nav.message = copy("agents.requests.answer_failed", {
      error: cause instanceof Error ? cause.message : String(cause),
    });
  }

  function answer(requestId: Approval["requestId"], decision: Decision) {
    if (answering.has(requestId)) return;
    answering.add(requestId);
    answerApproval(environmentId, threadId, requestId, decision).catch((cause: unknown) => {
      answering.delete(requestId);
      fail(cause);
    });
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

  function send(input: (typeof requests.userInputs)[number]) {
    const answers = buildPendingUserInputAnswers(input.questions, drafts);
    if (answers === null) {
      nav.message = copy("agents.requests.answer_all");
      return;
    }
    if (answering.has(input.requestId)) return;
    answering.add(input.requestId);
    answerQuestions(environmentId, threadId, input.requestId, answers).catch((cause: unknown) => {
      answering.delete(input.requestId);
      fail(cause);
    });
  }

  $effect(() => {
    if (!present) return;
    return nav.register("requests", {
      transient: true,
      ids: () => entries.map((entry) => entry.id),
      actions: {
        activate: (id) => entries.find((entry) => entry.id === id)?.activate(),
      },
    });
  });
</script>

{#if present}
  <div
    class="mx-auto flex w-full max-w-3xl flex-col gap-2 px-6 pb-2"
    role="region"
    aria-label={plain(copy("agents.region.requests"))}
    data-active={active || undefined}
    onpointerdown={() => nav.focus("requests")}
  >
    {#each requests.approvals as approval (approval.requestId)}
      <section class="overflow-hidden rounded-panel border border-amber-500/50 bg-amber-500/5">
        <div class={label}>
          <ShieldAlert class="size-3.5" /><Text
            text={copy("agents.requests.approval_needed", { kind: approval.requestKind })}
          />
        </div>
        <div class="flex flex-col gap-2 px-3 py-2">
          {#if approval.detail}<pre class={detail}>{approval.detail}</pre>{/if}
          {#if approval.reason}<p class="text-xs">{approval.reason}</p>{/if}
          <div class="flex flex-wrap gap-1.5">
            {#each approval.options ?? DEFAULT_OPTIONS as option (option.decision)}
              {@const id = `${approval.requestId}|${option.decision}`}
              <Button
                size="sm"
                variant={option.decision === "accept" ? "default" : "outline"}
                class={cursorRing(id)}
                data-cursor={id === cursor || undefined}
                tabindex={-1}
                disabled={answering.has(approval.requestId)}
                onpointerdown={() => nav.point("requests", id)}
                onclick={() => answer(approval.requestId, option.decision)}
              >
                <Text text={option.label} />
              </Button>
            {/each}
          </div>
        </div>
      </section>
    {/each}

    {#each requests.userInputs as input (input.requestId)}
      {@const ready = buildPendingUserInputAnswers(input.questions, drafts) !== null}
      <section class="overflow-hidden rounded-panel border border-amber-500/50 bg-amber-500/5">
        <div class={label}>
          <MessageCircleQuestionMark class="size-3.5" /><Text text={copy("agents.requests.question")} />
        </div>
        <div class="flex flex-col gap-3 px-3 py-2">
          {#each input.questions as question (question.id)}
            <div class="flex flex-col gap-1.5">
              <div class="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase">
                {question.header}
              </div>
              <p class="text-xs">{question.question}</p>
              <div class="flex flex-wrap gap-1.5">
                {#each question.options as option (option.label)}
                  {@const value = option.value ?? option.label}
                  {@const id = `${input.requestId}|${question.id}|${value}`}
                  {@const chosen = drafts[question.id]?.selectedOptionValues?.includes(value)}
                  <Button
                    size="sm"
                    variant={chosen ? "secondary" : "outline"}
                    class={cn(chosen && "border-foreground/40", cursorRing(id))}
                    data-cursor={id === cursor || undefined}
                    title={option.description}
                    tabindex={-1}
                    onpointerdown={() => nav.point("requests", id)}
                    onclick={() => choose(question.id, value, question.multiSelect)}
                  >
                    {#if chosen}<Check />{/if}{option.label}
                  </Button>
                {/each}
              </div>
              {#if question.allowCustomAnswer !== false}
                {@const id = customId(input.requestId, question.id)}
                <div
                  class={cursorRing(id)}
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
                      nav.point("requests", sendId(input.requestId));
                      return false;
                    }}
                  />
                </div>
              {/if}
            </div>
          {/each}
          <div>
            <Button
              size="sm"
              class={cursorRing(sendId(input.requestId))}
              data-cursor={sendId(input.requestId) === cursor || undefined}
              tabindex={-1}
              disabled={!ready || answering.has(input.requestId)}
              onpointerdown={() => nav.point("requests", sendId(input.requestId))}
              onclick={() => send(input)}
            >
              <Send /><Text text={copy("agents.requests.send")} />
            </Button>
          </div>
        </div>
      </section>
    {/each}
  </div>
{/if}

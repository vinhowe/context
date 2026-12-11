<script lang="ts">
  import { Badge, Button, Icon } from "@context/ui";
  import {
    feedbackCardPreview,
    feedbackConversationHint,
    feedbackPreviewFields,
    feedbackRequestFailureMessage,
    feedbackTraceSummary,
    type FeedbackRequestItem,
  } from "@t3tools/client-runtime/feedback-request";
  import type { EnvironmentId } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { copy } from "../lib/copy";
  import { isRequestCursor, requestCursorRing, runRequestSubmit, type RequestSubmitState } from "../lib/requestCards";
  import { answerFeedbackRequest } from "../lib/t3Requests";
  import RequestCard from "./RequestCard.svelte";
  import Text from "./Text.svelte";

  const { environmentId, item }: { environmentId: EnvironmentId; item: FeedbackRequestItem } = $props();

  let includeConversation = $state(false);
  let showTrace = $state(false);
  const status = $state<RequestSubmitState>({ submitting: false, error: null });

  const preview = $derived(feedbackCardPreview(item, includeConversation));
  const fields = $derived(feedbackPreviewFields(preview));
  const toggleConvId = $derived(`feedback|${item.id}|conversation`);
  const toggleTraceId = $derived(`feedback|${item.id}|trace`);

  function submit(answer: "send" | "decline") {
    void runRequestSubmit(
      status,
      () =>
        answerFeedbackRequest(environmentId, {
          threadId: item.threadId,
          turnItemId: item.id,
          answer,
          includeConversation,
        }),
      { formatError: feedbackRequestFailureMessage },
    );
  }
</script>

<RequestCard
  kind="feedback"
  requestId={item.id}
  icon="message-square"
  title={copy("agents.requests.feedback")}
  heading={copy("agents.requests.feedback_heading")}
  description={copy("agents.requests.feedback_body")}
  error={status.error}
  navKey={`feedback:${item.id}`}
  bodyNavEntries={[
    ...(item.conversationTrace !== undefined
      ? [{ id: toggleConvId, activate: () => (includeConversation = !includeConversation) }]
      : []),
    ...(preview.trace !== null ? [{ id: toggleTraceId, activate: () => (showTrace = !showTrace) }] : []),
  ]}
  actions={[
    {
      id: `feedback|${item.id}|decline`,
      label: copy("agents.requests.feedback_decline"),
      variant: "ghost",
      disabled: status.submitting,
      onClick: () => submit("decline"),
    },
    {
      id: `feedback|${item.id}|send`,
      label: copy("agents.requests.send"),
      icon: "send",
      iconClass: "size-3",
      disabled: status.submitting,
      onClick: () => submit("send"),
    },
  ]}
>
  {#if item.conversationTrace !== undefined}
    <div class="flex items-start justify-between gap-2 rounded-control border bg-card/60 px-2.5 py-2">
      <div class="min-w-0">
        <p class="text-xs text-foreground"><Text text={copy("agents.requests.feedback_include_conv")} /></p>
        <p class="text-2xs text-muted-foreground">{feedbackConversationHint(item.conversationTrace)}</p>
      </div>
      <Button
        size="sm"
        variant={includeConversation ? "secondary" : "outline"}
        class={requestCursorRing(toggleConvId)}
        data-cursor={isRequestCursor(toggleConvId)}
        tabindex={-1}
        disabled={status.submitting}
        onpointerdown={() => nav.point("requests", toggleConvId)}
        onclick={() => (includeConversation = !includeConversation)}
      >
        {#if includeConversation}<Icon name="check" />{/if}
        <Text text={copy(includeConversation ? "agents.requests.included" : "agents.requests.include")} />
      </Button>
    </div>
  {/if}

  <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
    {#each fields as field (field.label)}
      <dt class="text-muted-foreground">{field.label}</dt>
      <dd class="min-w-0 break-words text-foreground">{field.value}</dd>
    {/each}
  </dl>

  {#if preview.trace !== null}
    <div>
      <Button
        size="sm"
        variant="ghost"
        class={requestCursorRing(toggleTraceId)}
        data-cursor={isRequestCursor(toggleTraceId)}
        tabindex={-1}
        onpointerdown={() => nav.point("requests", toggleTraceId)}
        onclick={() => (showTrace = !showTrace)}
      >
        <Icon name={showTrace ? "chevron-down" : "chevron-right"} class="size-3" />
        <span class="text-2xs text-muted-foreground">{feedbackTraceSummary(preview.trace)}</span>
      </Button>
      {#if showTrace}
        <ol
          class="mt-1.5 flex max-h-48 flex-col gap-1 overflow-y-auto rounded-control border bg-muted/40 p-2 font-mono text-2xs"
        >
          {#each preview.trace.entries as entry, index (index)}
            <li class="flex flex-col gap-0.5">
              <div class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                <Badge variant="outline">T{entry.turn}</Badge>
                <span>{entry.type === "tool" ? (entry.tool ?? "tool") : entry.type}</span>
                {#if entry.outcome}<span>{entry.outcome}</span>{/if}
              </div>
              {#if entry.text}<p class="whitespace-pre-wrap text-foreground">{entry.text}</p>{/if}
            </li>
          {/each}
        </ol>
      {/if}
    </div>
  {/if}
</RequestCard>

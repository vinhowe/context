<script lang="ts">
  import { Badge, Button, Icon, cn, watch } from "@context/ui";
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
  import type { RequestNavEntry } from "../lib/requestCards";
  import { answerFeedbackRequest } from "../lib/t3Requests";
  import Text from "./Text.svelte";

  const {
    environmentId,
    item,
    cursor,
    active,
    onRegister,
  }: {
    environmentId: EnvironmentId;
    item: FeedbackRequestItem;
    cursor: string | null;
    active: boolean;
    onRegister: (key: string, entries: readonly RequestNavEntry[]) => () => void;
  } = $props();

  let includeConversation = $state(false);
  let showTrace = $state(false);
  let submitting = $state(false);
  let error = $state<string | null>(null);

  const preview = $derived(feedbackCardPreview(item, includeConversation));
  const fields = $derived(feedbackPreviewFields(preview));

  const toggleConvId = $derived(`feedback|${item.id}|conversation`);
  const toggleTraceId = $derived(`feedback|${item.id}|trace`);
  const sendId = $derived(`feedback|${item.id}|send`);
  const declineId = $derived(`feedback|${item.id}|decline`);

  function cursorRing(id: string) {
    if (id !== cursor) return "";
    return cn("outline-2 outline-offset-2", active ? "outline-ring" : "outline-border");
  }

  async function submit(answer: "send" | "decline") {
    if (submitting) return;
    submitting = true;
    error = null;
    try {
      await answerFeedbackRequest(environmentId, {
        threadId: item.threadId,
        turnItemId: item.id,
        answer,
        includeConversation,
      });
    } catch (cause: unknown) {
      error = feedbackRequestFailureMessage(cause);
    } finally {
      submitting = false;
    }
  }

  const navEntries = $derived<readonly RequestNavEntry[]>([
    ...(item.conversationTrace !== undefined
      ? [{ id: toggleConvId, activate: () => (includeConversation = !includeConversation) }]
      : []),
    ...(preview.trace !== null ? [{ id: toggleTraceId, activate: () => (showTrace = !showTrace) }] : []),
    { id: sendId, activate: () => void submit("send") },
    { id: declineId, activate: () => void submit("decline") },
  ]);

  watch(
    () => navEntries,
    (entries) => onRegister(`feedback:${item.id}`, entries),
  );
</script>

<section
  class="overflow-hidden rounded-panel border border-warning/50 bg-warning/5"
  data-request-kind="feedback"
  data-request-id={item.id}
>
  <div
    class="flex h-7 items-center gap-1.5 border-b border-warning/30 px-3 text-3xs font-medium tracking-wider text-warning uppercase"
  >
    <Icon name="message-square" class="size-3.5" /><Text text={copy("agents.requests.feedback")} />
  </div>
  <div class="flex flex-col gap-2.5 px-3 py-2.5">
    <div class="flex flex-col gap-1">
      <p class="text-xs font-medium text-foreground"><Text text={copy("agents.requests.feedback_heading")} /></p>
      <p class="text-2xs text-muted-foreground"><Text text={copy("agents.requests.feedback_body")} /></p>
    </div>

    {#if item.conversationTrace !== undefined}
      <div class="flex items-start justify-between gap-2 rounded-control border bg-card/60 px-2.5 py-2">
        <div class="min-w-0">
          <p class="text-xs text-foreground"><Text text={copy("agents.requests.feedback_include_conv")} /></p>
          <p class="text-2xs text-muted-foreground">{feedbackConversationHint(item.conversationTrace)}</p>
        </div>
        <Button
          size="sm"
          variant={includeConversation ? "secondary" : "outline"}
          class={cursorRing(toggleConvId)}
          data-cursor={toggleConvId === cursor || undefined}
          tabindex={-1}
          disabled={submitting}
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
          class={cursorRing(toggleTraceId)}
          data-cursor={toggleTraceId === cursor || undefined}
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
                {#if entry.text}
                  <p class="whitespace-pre-wrap text-foreground">{entry.text}</p>
                {/if}
              </li>
            {/each}
          </ol>
        {/if}
      </div>
    {/if}

    {#if error}
      <p role="alert" class="text-2xs text-destructive">{error}</p>
    {/if}

    <div class="flex items-center justify-end gap-1.5">
      <Button
        size="sm"
        variant="ghost"
        class={cursorRing(declineId)}
        data-cursor={declineId === cursor || undefined}
        tabindex={-1}
        disabled={submitting}
        onpointerdown={() => nav.point("requests", declineId)}
        onclick={() => void submit("decline")}
      >
        <Text text={copy("agents.requests.feedback_decline")} />
      </Button>
      <Button
        size="sm"
        variant="default"
        class={cursorRing(sendId)}
        data-cursor={sendId === cursor || undefined}
        tabindex={-1}
        disabled={submitting}
        onpointerdown={() => nav.point("requests", sendId)}
        onclick={() => void submit("send")}
      >
        <Icon name="send" class="size-3" />
        <Text text={copy("agents.requests.send")} />
      </Button>
    </div>
  </div>
</section>

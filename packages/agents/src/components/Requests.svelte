<script lang="ts" module>
  import { SvelteSet } from "svelte/reactivity";

  /**
   * Requests answered but not yet gone from the server's state. A second answer is ignored, and
   * the set outlives the component so switching threads and back cannot answer twice.
   */
  const answering = new SvelteSet<string>();
</script>

<script lang="ts">
  import { Button, Icon, cn } from "@context/ui";
  import { SvelteMap } from "svelte/reactivity";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain, type Text as Shown } from "../lib/copy";
  import { EMPTY_CARD_REQUESTS, type PendingCardRequests, type RequestNavEntry } from "../lib/requestCards";
  import { answerApproval, type EnvironmentId, type pendingRequests, type ThreadId } from "../lib/t3";
  import FeedbackRequestCard from "./FeedbackRequestCard.svelte";
  import HandoffRequestCard from "./HandoffRequestCard.svelte";
  import LinkRequestCard from "./LinkRequestCard.svelte";
  import SecretRequestCard from "./SecretRequestCard.svelte";
  import Text from "./Text.svelte";
  import UserInputRequestCard from "./UserInputRequestCard.svelte";

  const {
    environmentId,
    threadId,
    requests,
    cardRequests = EMPTY_CARD_REQUESTS,
    paneActive = true,
  }: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
    requests: ReturnType<typeof pendingRequests>;
    cardRequests?: PendingCardRequests | undefined;
    paneActive?: boolean | undefined;
  } = $props();

  type Approval = (typeof requests.approvals)[number];
  type Decision = NonNullable<Approval["options"]>[number]["decision"];

  const DEFAULT_OPTIONS: readonly { readonly decision: Decision; readonly label: Shown }[] = [
    { decision: "accept", label: copy("agents.requests.approve") },
    { decision: "decline", label: copy("agents.requests.decline") },
  ];

  const cardEntries = new SvelteMap<string, readonly RequestNavEntry[]>();

  function registerCard(key: string, items: readonly RequestNavEntry[]): () => void {
    cardEntries.set(key, items);
    return () => {
      if (cardEntries.get(key) === items) cardEntries.delete(key);
    };
  }

  /** Every control in screen order: what the cursor walks and Enter activates. */
  const entries = $derived<readonly RequestNavEntry[]>([
    ...requests.approvals.flatMap((approval) =>
      (approval.options ?? DEFAULT_OPTIONS).map((option) => ({
        id: `${approval.requestId}|${option.decision}`,
        activate: () => answer(approval.requestId, option.decision),
      })),
    ),
    ...requests.userInputs.flatMap((input) => cardEntries.get(`userInput:${input.requestId}`) ?? []),
    ...cardRequests.secrets.flatMap((item) => cardEntries.get(`secret:${item.id}`) ?? []),
    ...cardRequests.links.flatMap((item) => cardEntries.get(`link:${item.id}`) ?? []),
    ...cardRequests.handoffs.flatMap((item) => cardEntries.get(`handoff:${item.id}`) ?? []),
    ...cardRequests.feedbacks.flatMap((item) => cardEntries.get(`feedback:${item.id}`) ?? []),
  ]);

  const hasCards = $derived(
    requests.approvals.length > 0 ||
      requests.userInputs.length > 0 ||
      cardRequests.secrets.length > 0 ||
      cardRequests.links.length > 0 ||
      cardRequests.handoffs.length > 0 ||
      cardRequests.feedbacks.length > 0,
  );
  const cursor = $derived(paneActive ? nav.cursor("requests") : null);
  const active = $derived(paneActive && nav.isActive("requests"));

  const label =
    "flex h-7 items-center gap-1.5 border-b border-warning/30 px-3 text-3xs font-medium tracking-wider text-warning uppercase";
  const detail = "max-h-48 overflow-auto border bg-muted/40 p-2 font-mono text-2xs/relaxed whitespace-pre-wrap";

  function cursorRing(id: string) {
    if (id !== cursor) return "";
    return cn("outline-2 outline-offset-2", active ? "outline-ring" : "outline-border");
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

  $effect(() => {
    if (!paneActive || !hasCards) return;
    return nav.register("requests", {
      transient: true,
      ids: () => entries.map((entry) => entry.id),
      actions: {
        activate: (id) => entries.find((entry) => entry.id === id)?.activate(),
      },
    });
  });
</script>

{#if hasCards}
  <div
    class="mx-auto flex w-full max-w-3xl flex-col gap-2 px-6 pb-2"
    role="region"
    aria-label={plain(copy("agents.region.requests"))}
    data-active={active || undefined}
    onpointerdown={() => nav.focus("requests")}
  >
    {#each requests.approvals as approval (approval.requestId)}
      <section class="overflow-hidden rounded-panel border border-warning/50 bg-warning/5">
        <div class={label}>
          <Icon name="shield-alert" class="size-3.5" /><Text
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
      <UserInputRequestCard
        {environmentId}
        {threadId}
        {input}
        {cursor}
        {active}
        {answering}
        onRegister={registerCard}
        onFail={fail}
      />
    {/each}

    {#each cardRequests.secrets as item (item.id)}
      <SecretRequestCard {environmentId} {item} {cursor} {active} onRegister={registerCard} />
    {/each}

    {#each cardRequests.links as item (item.id)}
      <LinkRequestCard {environmentId} {item} {cursor} {active} onRegister={registerCard} />
    {/each}

    {#each cardRequests.handoffs as item (item.id)}
      <HandoffRequestCard {environmentId} {item} {cursor} {active} onRegister={registerCard} />
    {/each}

    {#each cardRequests.feedbacks as item (item.id)}
      <FeedbackRequestCard {environmentId} {item} {cursor} {active} onRegister={registerCard} />
    {/each}
  </div>
{/if}

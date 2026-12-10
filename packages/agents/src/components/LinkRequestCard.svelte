<script lang="ts">
  import { Button, Icon, cn, watch } from "@context/ui";
  import {
    linkRequestAnswerInput,
    linkRequestDefaultAccess,
    linkRequestFailureMessage,
    linkRequestTargetName,
    type LinkRequestItem,
  } from "@t3tools/client-runtime/link-request";
  import type { AuthMcpClientAccess, EnvironmentId } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { LINK_ACCESS_OPTIONS, type RequestNavEntry } from "../lib/requestCards";
  import { answerLinkRequest, environmentPeerLinks } from "../lib/t3Requests";
  import Text from "./Text.svelte";

  const {
    environmentId,
    item,
    cursor,
    active,
    onRegister,
  }: {
    environmentId: EnvironmentId;
    item: LinkRequestItem;
    cursor: string | null;
    active: boolean;
    onRegister: (key: string, entries: readonly RequestNavEntry[]) => () => void;
  } = $props();

  const existingLinks = $derived(environmentPeerLinks(environmentId).filter((link) => link.status !== "expired"));
  const initialExisting = $derived(
    item.environmentId
      ? (existingLinks.find((link) => link.environmentId === item.environmentId)?.environmentId ?? null)
      : null,
  );

  let selectedExisting = $state<EnvironmentId | null>(null);
  let useManualAddress = $state(false);
  let addressOverride = $state<string | null>(null);
  let accessOverride = $state<AuthMcpClientAccess | null>(null);
  let pairingCode = $state("");
  let submitting = $state(false);
  let error = $state<string | null>(null);

  const address = $derived(addressOverride ?? item.url ?? "");
  const access = $derived(accessOverride ?? linkRequestDefaultAccess(item));

  let addressEl: HTMLInputElement | undefined = $state();
  let codeEl: HTMLInputElement | undefined = $state();

  const activeExistingId = $derived(useManualAddress ? null : (selectedExisting ?? initialExisting));
  const targetName = $derived(linkRequestTargetName(item));
  const addressId = $derived(`link|${item.id}|address`);
  const codeId = $derived(`link|${item.id}|code`);
  const submitId = $derived(`link|${item.id}|submit`);
  const declineId = $derived(`link|${item.id}|decline`);

  const canSubmit = $derived(
    activeExistingId !== null ||
      linkRequestAnswerInput(item, {
        type: "link",
        target: { url: address },
        access,
        pairingCode,
      }) !== null,
  );

  function existingEntryId(id: EnvironmentId) {
    return `link|${item.id}|existing|${id}`;
  }

  function accessEntryId(value: AuthMcpClientAccess) {
    return `link|${item.id}|access|${value}`;
  }

  function cursorRing(id: string) {
    if (id !== cursor) return "";
    return cn("outline-2 outline-offset-2", active ? "outline-ring" : "outline-border");
  }

  async function submitLink() {
    if (submitting) return;
    const payload =
      activeExistingId !== null
        ? linkRequestAnswerInput(item, { type: "use-existing", environmentId: activeExistingId })
        : linkRequestAnswerInput(item, {
            type: "link",
            target: { url: address },
            access,
            pairingCode,
          });
    if (payload === null) return;
    submitting = true;
    error = null;
    const savedCode = pairingCode;
    pairingCode = "";
    try {
      await answerLinkRequest(environmentId, payload);
    } catch (cause: unknown) {
      pairingCode = savedCode;
      error = linkRequestFailureMessage(cause);
    } finally {
      submitting = false;
    }
  }

  async function decline() {
    if (submitting) return;
    const payload = linkRequestAnswerInput(item, { type: "decline" });
    if (payload === null) return;
    submitting = true;
    error = null;
    try {
      await answerLinkRequest(environmentId, payload);
    } catch (cause: unknown) {
      error = linkRequestFailureMessage(cause);
    } finally {
      submitting = false;
    }
  }

  function onInputKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      (event.currentTarget as HTMLInputElement).blur();
      nav.leaveEditor();
    } else if (event.key === "Enter" && canSubmit) {
      event.preventDefault();
      void submitLink();
    }
  }

  const navEntries = $derived<readonly RequestNavEntry[]>([
    ...existingLinks.map((link) => ({
      id: existingEntryId(link.environmentId),
      activate: () => {
        if (activeExistingId === link.environmentId) {
          useManualAddress = true;
          selectedExisting = null;
        } else {
          useManualAddress = false;
          selectedExisting = link.environmentId;
        }
      },
    })),
    ...(activeExistingId === null
      ? [
          ...(item.url === undefined ? [{ id: addressId, activate: () => addressEl?.focus() }] : []),
          ...LINK_ACCESS_OPTIONS.map((option) => ({
            id: accessEntryId(option.value),
            activate: () => {
              accessOverride = option.value;
            },
          })),
          { id: codeId, activate: () => codeEl?.focus() },
        ]
      : []),
    { id: submitId, activate: () => void submitLink() },
    { id: declineId, activate: () => void decline() },
  ]);

  watch(
    () => navEntries,
    (entries) => onRegister(`link:${item.id}`, entries),
  );
</script>

<section
  class="overflow-hidden rounded-panel border border-warning/50 bg-warning/5"
  data-request-kind="link"
  data-request-id={item.id}
>
  <div
    class="flex h-7 items-center gap-1.5 border-b border-warning/30 px-3 text-3xs font-medium tracking-wider text-warning uppercase"
  >
    <Icon name="link" class="size-3.5" /><Text text={copy("agents.requests.link")} />
  </div>
  <div class="flex flex-col gap-2.5 px-3 py-2.5">
    <div class="flex flex-col gap-1">
      <p class="text-xs font-medium text-foreground">
        <Text text={copy("agents.requests.link_heading", { target: targetName })} />
      </p>
      {#if item.reason.trim()}
        <p class="text-xs text-muted-foreground">{item.reason}</p>
      {/if}
    </div>

    {#if existingLinks.length > 0}
      <div class="flex flex-col gap-1">
        <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
          <Text text={copy("agents.requests.existing_links")} />
        </span>
        <div class="flex flex-wrap gap-1.5">
          {#each existingLinks as link (link.environmentId)}
            {@const entryId = existingEntryId(link.environmentId)}
            {@const chosen = activeExistingId === link.environmentId}
            <Button
              size="sm"
              variant={chosen ? "secondary" : "outline"}
              class={cn(chosen && "border-foreground/40", cursorRing(entryId))}
              data-cursor={entryId === cursor || undefined}
              tabindex={-1}
              disabled={submitting}
              onpointerdown={() => nav.point("requests", entryId)}
              onclick={() => {
                if (chosen) {
                  useManualAddress = true;
                  selectedExisting = null;
                } else {
                  useManualAddress = false;
                  selectedExisting = link.environmentId;
                }
              }}
            >
              {#if chosen}<Icon name="check" />{/if}{link.label}
            </Button>
          {/each}
        </div>
      </div>
    {/if}

    {#if activeExistingId === null}
      {#if item.url === undefined}
        <input
          bind:this={addressEl}
          type="text"
          autocomplete="off"
          spellcheck={false}
          disabled={submitting}
          placeholder={plain(copy("agents.requests.link_address_placeholder"))}
          value={address}
          data-cursor={addressId === cursor || undefined}
          class={cn(
            "h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring",
            cursorRing(addressId),
          )}
          onpointerdown={() => nav.point("requests", addressId)}
          oninput={(event) => {
            addressOverride = event.currentTarget.value;
            error = null;
          }}
          onkeydown={onInputKeydown}
        />
      {/if}

      <div class="flex flex-col gap-1">
        <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
          <Text text={copy("agents.requests.link_access")} />
        </span>
        <div class="flex flex-wrap gap-1.5">
          {#each LINK_ACCESS_OPTIONS as option (option.value)}
            {@const entryId = accessEntryId(option.value)}
            {@const chosen = access === option.value}
            <Button
              size="sm"
              variant={chosen ? "secondary" : "outline"}
              class={cn(chosen && "border-foreground/40", cursorRing(entryId))}
              data-cursor={entryId === cursor || undefined}
              tabindex={-1}
              disabled={submitting}
              onpointerdown={() => nav.point("requests", entryId)}
              onclick={() => (accessOverride = option.value)}
            >
              {#if chosen}<Icon name="check" />{/if}<Text text={copy(option.copyKey)} />
            </Button>
          {/each}
        </div>
      </div>

      <input
        bind:this={codeEl}
        type="password"
        autocomplete="off"
        spellcheck={false}
        disabled={submitting}
        placeholder={plain(copy("agents.requests.link_code_placeholder"))}
        value={pairingCode}
        data-cursor={codeId === cursor || undefined}
        class={cn(
          "h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring",
          cursorRing(codeId),
        )}
        onpointerdown={() => nav.point("requests", codeId)}
        oninput={(event) => {
          pairingCode = event.currentTarget.value;
          error = null;
        }}
        onkeydown={onInputKeydown}
      />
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
        onclick={() => void decline()}
      >
        <Text text={copy("agents.requests.decline")} />
      </Button>
      <Button
        size="sm"
        variant="default"
        class={cursorRing(submitId)}
        data-cursor={submitId === cursor || undefined}
        tabindex={-1}
        disabled={submitting || !canSubmit}
        onpointerdown={() => nav.point("requests", submitId)}
        onclick={() => void submitLink()}
      >
        <Icon name="link" class="size-3" />
        <Text
          text={copy(activeExistingId !== null ? "agents.requests.use_existing_link" : "agents.requests.link_action")}
        />
      </Button>
    </div>
  </div>
</section>

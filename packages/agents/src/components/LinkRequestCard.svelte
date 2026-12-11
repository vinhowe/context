<script lang="ts">
  import { cn } from "@context/ui";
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
  import {
    isRequestCursor,
    LINK_ACCESS_OPTIONS,
    onRequestInputKeydown,
    pillNavEntries,
    REQUEST_INPUT_CLASS,
    requestCursorRing,
    runRequestSubmit,
    type RequestOptionPill,
    type RequestSubmitState,
  } from "../lib/requestCards";
  import { answerLinkRequest, environmentPeerLinks } from "../lib/t3Requests";
  import RequestCard from "./RequestCard.svelte";
  import RequestOptionPills from "./RequestOptionPills.svelte";

  const { environmentId, item }: { environmentId: EnvironmentId; item: LinkRequestItem } = $props();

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
  const status = $state<RequestSubmitState>({ submitting: false, error: null });

  const address = $derived(addressOverride ?? item.url ?? "");
  const access = $derived(accessOverride ?? linkRequestDefaultAccess(item));
  const activeExistingId = $derived(useManualAddress ? null : (selectedExisting ?? initialExisting));
  const addressId = $derived(`link|${item.id}|address`);
  const codeId = $derived(`link|${item.id}|code`);

  let addressEl: HTMLInputElement | undefined = $state();
  let codeEl: HTMLInputElement | undefined = $state();

  const canSubmit = $derived(
    activeExistingId !== null ||
      linkRequestAnswerInput(item, { type: "link", target: { url: address }, access, pairingCode }) !== null,
  );

  function submitLink() {
    const payload =
      activeExistingId !== null
        ? linkRequestAnswerInput(item, { type: "use-existing", environmentId: activeExistingId })
        : linkRequestAnswerInput(item, { type: "link", target: { url: address }, access, pairingCode });
    if (payload === null) return;
    const savedCode = pairingCode;
    pairingCode = "";
    void runRequestSubmit(status, () => answerLinkRequest(environmentId, payload), {
      formatError: linkRequestFailureMessage,
      onError: () => (pairingCode = savedCode),
    });
  }

  function decline() {
    const payload = linkRequestAnswerInput(item, { type: "decline" });
    if (payload === null) return;
    void runRequestSubmit(status, () => answerLinkRequest(environmentId, payload), {
      formatError: linkRequestFailureMessage,
    });
  }

  function onInputKeydown(event: KeyboardEvent) {
    onRequestInputKeydown(event, { canSubmit, onSubmit: submitLink, onEscape: () => nav.leaveEditor() });
  }

  const existingPills = $derived<readonly RequestOptionPill[]>(
    existingLinks.map((link) => {
      const chosen = activeExistingId === link.environmentId;
      return {
        key: link.environmentId,
        entryId: `link|${item.id}|existing|${link.environmentId}`,
        label: link.label,
        selected: chosen,
        onSelect: () => {
          useManualAddress = chosen;
          selectedExisting = chosen ? null : link.environmentId;
        },
      };
    }),
  );

  const accessPills = $derived<readonly RequestOptionPill[]>(
    LINK_ACCESS_OPTIONS.map((option) => ({
      key: option.value,
      entryId: `link|${item.id}|access|${option.value}`,
      label: copy(option.copyKey),
      selected: access === option.value,
      onSelect: () => (accessOverride = option.value),
    })),
  );
</script>

<RequestCard
  kind="link"
  requestId={item.id}
  icon="link"
  title={copy("agents.requests.link")}
  heading={copy("agents.requests.link_heading", { target: linkRequestTargetName(item) })}
  description={item.reason.trim() ? item.reason : null}
  descriptionClass="text-xs text-muted-foreground"
  error={status.error}
  navKey={`link:${item.id}`}
  bodyNavEntries={[
    ...pillNavEntries(existingPills),
    ...(activeExistingId === null
      ? [
          ...(item.url === undefined ? [{ id: addressId, activate: () => addressEl?.focus() }] : []),
          ...pillNavEntries(accessPills),
          { id: codeId, activate: () => codeEl?.focus() },
        ]
      : []),
  ]}
  actions={[
    {
      id: `link|${item.id}|decline`,
      label: copy("agents.requests.decline"),
      variant: "ghost",
      disabled: status.submitting,
      onClick: decline,
    },
    {
      id: `link|${item.id}|submit`,
      label: copy(activeExistingId !== null ? "agents.requests.use_existing_link" : "agents.requests.link_action"),
      icon: "link",
      iconClass: "size-3",
      disabled: status.submitting || !canSubmit,
      onClick: submitLink,
    },
  ]}
>
  {#if existingLinks.length > 0}
    <RequestOptionPills
      label={copy("agents.requests.existing_links")}
      items={existingPills}
      disabled={status.submitting}
    />
  {/if}

  {#if activeExistingId === null}
    {#if item.url === undefined}
      <input
        bind:this={addressEl}
        type="text"
        autocomplete="off"
        spellcheck={false}
        disabled={status.submitting}
        placeholder={plain(copy("agents.requests.link_address_placeholder"))}
        value={address}
        data-cursor={isRequestCursor(addressId)}
        class={cn(REQUEST_INPUT_CLASS, requestCursorRing(addressId))}
        onpointerdown={() => nav.point("requests", addressId)}
        oninput={(event) => {
          addressOverride = event.currentTarget.value;
          status.error = null;
        }}
        onkeydown={onInputKeydown}
      />
    {/if}

    <RequestOptionPills label={copy("agents.requests.link_access")} items={accessPills} disabled={status.submitting} />

    <input
      bind:this={codeEl}
      type="password"
      autocomplete="off"
      spellcheck={false}
      disabled={status.submitting}
      placeholder={plain(copy("agents.requests.link_code_placeholder"))}
      value={pairingCode}
      data-cursor={isRequestCursor(codeId)}
      class={cn(REQUEST_INPUT_CLASS, requestCursorRing(codeId))}
      onpointerdown={() => nav.point("requests", codeId)}
      oninput={(event) => {
        pairingCode = event.currentTarget.value;
        status.error = null;
      }}
      onkeydown={onInputKeydown}
    />
  {/if}
</RequestCard>

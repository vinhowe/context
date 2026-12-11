<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import { Button, Icon, type IconName } from "@context/ui";
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";

  type ButtonVariant =
    "default" | "outline" | "floating" | "secondary" | "ghost" | "destructive" | "ghost-destructive" | "link";
  type ButtonSize = "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";

  interface Props extends Omit<HTMLButtonAttributes, "class" | "disabled" | "onclick" | "aria-label" | "aria-pressed"> {
    icon: IconName;
    iconClass?: string;
    label?: string | undefined;
    copyId?: string | undefined;
    ariaLabel?: string | undefined;
    shortcut?: string | undefined;
    side?: "top" | "bottom";
    align?: "center" | "start" | "end";
    active?: boolean | undefined;
    pressed?: boolean | "mixed" | undefined;
    variant?: ButtonVariant | undefined;
    size?: ButtonSize;
    disabled?: boolean;
    tooltipDisabled?: boolean | undefined;
    class?: string | undefined;
    onclick?: ((e: MouseEvent) => void) | undefined;
    children?: Snippet;
  }

  const {
    icon,
    iconClass = "size-3.5",
    label,
    copyId,
    ariaLabel,
    shortcut,
    side = "top",
    align = "center",
    active,
    pressed,
    variant,
    size = "default",
    disabled = false,
    tooltipDisabled,
    class: className,
    onclick,
    children,
    ...restProps
  }: Props = $props();

  const copyStore = getCopyStore();
  const resolvedLabel = $derived(label ?? (copyId ? copyText(copyStore, copyId).text : undefined));
  const resolvedVariant = $derived<ButtonVariant>(variant ?? (active ? "default" : "ghost"));
  const resolvedPressed = $derived(pressed ?? active);
  const resolvedClass = $derived(className ?? (size === "icon" ? undefined : "px-1.5"));
  const resolvedAriaLabel = $derived(ariaLabel ?? (children ? undefined : resolvedLabel));
</script>

<CanvasTooltip
  label={label ?? undefined}
  copyId={label === undefined ? copyId : undefined}
  {shortcut}
  {side}
  {align}
  disabled={tooltipDisabled ?? disabled}
>
  <Button
    variant={resolvedVariant}
    {size}
    {disabled}
    aria-label={resolvedAriaLabel}
    aria-pressed={resolvedPressed}
    class={resolvedClass}
    {onclick}
    {...restProps}
  >
    <Icon name={icon} class={iconClass} />
    {@render children?.()}
  </Button>
</CanvasTooltip>

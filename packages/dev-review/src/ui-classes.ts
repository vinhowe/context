// Shared compact Tailwind button class strings for @context/dev-review overlays.
const ACTIVE = "border-primary bg-primary font-semibold text-primary-foreground";
const IDLE = "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground";

const MINI_BASE = "inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border px-1.5 text-3xs";
const SM_BASE =
  "inline-flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-control border px-1.5 text-2xs";
const MD_BASE = "inline-flex h-7 cursor-pointer items-center gap-1 rounded-control border px-2.5 text-xs";

export const DEV_BTN = {
  mini: `${MINI_BASE} ${IDLE}`,
  miniDanger: `${MINI_BASE} border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-destructive`,
  miniPrimary: `${MINI_BASE} ${ACTIVE} hover:bg-primary/90`,
  miniToggle: (active: boolean): string => `${MINI_BASE} ${active ? ACTIVE : IDLE}`,
  sm: `${SM_BASE} ${IDLE}`,
  smToggle: (active: boolean): string => `${SM_BASE} px-2 ${active ? ACTIVE : IDLE}`,
  smPrimary:
    "h-6 cursor-pointer rounded-control bg-primary px-2.5 text-2xs font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-default disabled:opacity-40",
  md: `${MD_BASE} ${IDLE}`,
  mdToggle: (active: boolean): string => `${MD_BASE} ${active ? ACTIVE : IDLE}`,
  mdPrimary:
    "h-7 cursor-pointer rounded-control border border-transparent bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50",
} as const;

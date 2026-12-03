# `@context/ui` Icons & Primitives

Non-focus-trapping Svelte 5 UI primitives shared across `apps/canvas-web`, `packages/agents`, and `apps/sidebar` (`Badge`, `Button`, `FloatingBar`, `FloatingSurface`, `Icon`, `Kbd`, `Separator`, `Tooltip`). Never add focus-trapping controls (`Dialog`, `Popover`, `Select`) here; they break vim key ownership (`invariant/agents-ui-primitives`).

## 2.5D Studio Icons (`<Icon>`)

- **Always use `<Icon name="..." />` from `@context/ui`** (never Lucide or Unicode UI symbols; enforced by `invariant/no-lucide-icons`).
- All icons are stroke-only centerlines compiled from upstream `phosphor-icons/core/raw/duotone/` (MIT) into four cohesive domain modules:
  - `packages/ui/src/icons/core-icons.ts` (shared chrome & actions)
  - `packages/ui/src/icons/canvas-icons.ts` (canvas tools, alignment, typography, keycaps)
  - `packages/ui/src/icons/status-icons.ts` (status, arrows, chevrons, alerts, media, connectivity)
  - `packages/ui/src/icons/workspace-icons.ts` (agents, git, files, lists, browser, devices)
- **Visual contract (`Icon.svelte`, `icons/lighting.ts`):** top-left `(36,28)`→`(220,228)` studio key-light gradient (`Floor 0.38`, Lambertian `45%` mid-stop), per-icon contrast gain (`--icon-gain`, `--icon-surface-l`), and SVG `<mask>` precomposition per tier.

## Adding a Missing Icon

1. Inspect elements: `node scripts/add-icon.ts <icon-name> <phosphor-slug> --inspect`
2. Compile with tiers: `node scripts/add-icon.ts <icon-name> <phosphor-slug> --group core|canvas|status|workspace [--secondary 1,2] [--tertiary 3]`
3. **Tiers:** T1 foreground/front plane; T2 enclosing vessel/axis/rear plane; T3 deepest 3-layer plane only. Keep open chevrons; reserve `ribbons` for sweeping curves.

## Floating Island Pods (`packages/ui-theme/theme.css`)

- **Tier 0 (Docked/Recessed):** flat `bg-background`/`bg-sidebar`/`bg-surface`, zero blur/shadow (`rounded-control` 6px).
- **Tier 1 (Floating Chrome):** use `<FloatingBar>` (horizontal action pods: `10+4=14px`) or `<FloatingSurface kind="menu" | "dialog">` (`menu`: `data-surface="pod"` + `rounded-pod p-1`; `dialog`: `rounded-dialog p-3`). Inside `data-surface="pod"`, `<Button>` and `<Separator>` rebind automatically to bevelled active tiles and soft pod hover.
- **Tier 2 (Callouts):** tooltips and toasts use `surface-pod-inverted`. Swatches use `<ColorSwatch>`.
- **Squircles:** `theme.css` applies `corner-shape: superellipse(1.7)` + `1.5×` `@supports` radius compensation (matching SwiftUI `.continuous`, keeping `rounded-full` circular and iPad tokens `1×`).
- **Optical icon padding:** `@layer components` in `theme.css` trims leading/trailing icon edges via `:has(> svg)` on `[data-slot="button" | "badge"]` (`--btn-px` / `--btn-icon-px`; utility overrides always win).

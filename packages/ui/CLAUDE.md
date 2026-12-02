# `@context/ui` Icons & Primitives

Non-focus-trapping Svelte 5 UI primitives shared across `apps/canvas-web`, `packages/agents`, and `apps/sidebar` (`Badge`, `Button`, `FloatingBar`, `Icon`, `Kbd`, `Separator`). Never add focus-trapping controls (`Dialog`, `Popover`, `Select`) here; they break vim key ownership (`invariant/agents-ui-primitives`).

## 2.5D Studio Icons (`<Icon>`)

- **Always use `<Icon name="..." />` from `@context/ui`** (never Lucide or Unicode UI symbols; enforced by `invariant/no-lucide-icons`).
- All icons are stroke-only centerlines compiled from upstream `phosphor-icons/core/raw/duotone/` (MIT) into four cohesive domain modules:
  - `packages/ui/src/icons/core-icons.ts` (shared chrome & actions)
  - `packages/ui/src/icons/canvas-icons.ts` (canvas tools, alignment, typography, keycaps)
  - `packages/ui/src/icons/status-icons.ts` (status, arrows, chevrons, alerts, media, connectivity)
  - `packages/ui/src/icons/workspace-icons.ts` (agents, git, files, lists, browser, devices)
- **Visual contract (`packages/ui/src/Icon.svelte`):**
  - Directional top-left `(36, 28)` → bottom-right `(220, 228)` studio key-light gradient using `currentColor` + `stop-opacity` (`Opacity Floor = 0.38`, `T1 Gradient = 100%`: Tier 1 `1.00 → 0.38`, Tier 2 `0.71 → 0.38`, Tier 3 `0.51 → 0.28`).
  - Every tier is precomposed via SVG `<mask>` (union of same-tier strokes in `#fff`, higher tiers punched out in `#000`) so overlapping strokes never double-expose on any background.

## Adding a Missing Icon

1. Pick the Phosphor icon slug from `phosphor-icons/core/raw/duotone/` and inspect its elements:
   ```sh
   node scripts/add-icon.ts <icon-name> <phosphor-slug> --inspect
   ```
2. Compile it into the matching domain module with physical tiers:
   ```sh
   node scripts/add-icon.ts <icon-name> <phosphor-slug> --group core|canvas|status|workspace [--secondary 1,2] [--tertiary 3]
   ```
3. **Tier rules (keep icons physically consistent):**
   - **Tier 1 (primary):** foreground subject, active symbol, or front plane (`lock` body, `copy` front card, checkmark, slash on `*-off` icons, aligned blocks).
   - **Tier 2 (secondary):** enclosing frame, vessel, rear plane, or axis guide (`lock` shackle, `copy` rear card, outer circle/triangle, `align-*` axis line, `archive` bin).
   - **Tier 3 (tertiary):** deepest plane on 3-layer icons only (`layers` bottom chevron, `cpu` pins, `list-filter` bottom bar).
   - **Open chevrons:** for plain arrows/carets, keep open chevrons rather than Phosphor's closed duotone triangles.
   - **Ribbons:** reserve `ribbons` spans strictly for long sweeping curves (`undo`, `redo`, `link`, `refresh`, `rotate-ccw`, `rotate-cw`).

/** Elevation tier for 2.5D studio key-light sweep: 1 = primary, 2 = secondary, 3 = tertiary. */
export type IconTier = 1 | 2 | 3;

/** Stroke path in Phosphor's 256x256 coordinate space assigned to an elevation tier. */
export type StudioStroke = readonly [d: string, tier: IconTier];

/** Filled circular dot (keyhole, alert dot, tag hole, grip dots) assigned to a tier. */
export type StudioDot = readonly [cx: number, cy: number, r: number, tier: IconTier];

/** Monotonic along-the-curve span for long sweeping ribbons (undo, redo, link, refresh, rotate). */
export type RibbonSpan = readonly [d: string, x1: number, y1: number, x2: number, y2: number, o0: number, o1: number];

export interface IconDef {
  readonly strokes?: readonly StudioStroke[];
  readonly dots?: readonly StudioDot[];
  readonly ribbons?: readonly RibbonSpan[];
}

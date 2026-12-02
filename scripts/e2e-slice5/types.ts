import { type TestCase } from "../e2e/types.ts";

export const SLICE5_FEATURES = [
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "F13",
] as const;

export type Slice5FeatureId = (typeof SLICE5_FEATURES)[number];

export type Slice5TestCase = TestCase<Slice5FeatureId>;

export function isSlice5FeatureId(val: string): val is Slice5FeatureId {
  return (SLICE5_FEATURES as readonly string[]).includes(val);
}

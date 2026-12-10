import { describe, expect, it } from "vitest";

import {
  computePreservedScrollTop,
  shouldAutoLoadEarlier,
  shouldShowHistoryControl,
  TOP_LOAD_THRESHOLD_PX,
} from "./threadHistory";

describe("shouldShowHistoryControl", () => {
  it("shows when more history exists, while loading, or on error", () => {
    expect(shouldShowHistoryControl({ hasMoreHistory: true, loading: false, error: null })).toBe(true);
    expect(shouldShowHistoryControl({ hasMoreHistory: false, loading: true, error: null })).toBe(true);
    expect(shouldShowHistoryControl({ hasMoreHistory: false, loading: false, error: "Network error" })).toBe(true);
    expect(shouldShowHistoryControl({ hasMoreHistory: false, loading: false, error: null })).toBe(false);
  });
});

describe("shouldAutoLoadEarlier", () => {
  const base = {
    scrollTop: 40,
    scrollHeight: 1600,
    clientHeight: 600,
    hasMoreHistory: true,
    loading: false,
    hasError: false,
    itemCount: 12,
  };

  it("triggers when scrolled within the top threshold of a scrollable list", () => {
    expect(shouldAutoLoadEarlier(base)).toBe(true);
    expect(shouldAutoLoadEarlier({ ...base, scrollTop: TOP_LOAD_THRESHOLD_PX })).toBe(true);
    expect(shouldAutoLoadEarlier({ ...base, scrollTop: TOP_LOAD_THRESHOLD_PX + 1 })).toBe(false);
  });

  it("does not trigger when loading, errored, empty, unscrollable, or exhausted", () => {
    expect(shouldAutoLoadEarlier({ ...base, loading: true })).toBe(false);
    expect(shouldAutoLoadEarlier({ ...base, hasError: true })).toBe(false);
    expect(shouldAutoLoadEarlier({ ...base, hasMoreHistory: false })).toBe(false);
    expect(shouldAutoLoadEarlier({ ...base, itemCount: 0 })).toBe(false);
    expect(shouldAutoLoadEarlier({ ...base, scrollHeight: 500, clientHeight: 600 })).toBe(false);
  });
});

describe("computePreservedScrollTop", () => {
  it("uses anchor element offset delta when the anchor remains mounted", () => {
    const next = computePreservedScrollTop(
      { anchorId: "item-10", anchorOffsetTop: 24, scrollTop: 50, scrollHeight: 1000 },
      { scrollHeight: 1850, anchorOffsetTop: 844 },
    );
    expect(next).toBe(870);
  });

  it("falls back to scrollHeight delta when no anchor offset is available", () => {
    const next = computePreservedScrollTop(
      { anchorId: null, anchorOffsetTop: null, scrollTop: 30, scrollHeight: 1000 },
      { scrollHeight: 1750, anchorOffsetTop: null },
    );
    expect(next).toBe(780);
  });

  it("never returns a negative scrollTop", () => {
    const next = computePreservedScrollTop(
      { anchorId: "item-1", anchorOffsetTop: 120, scrollTop: 10, scrollHeight: 1000 },
      { scrollHeight: 900, anchorOffsetTop: 20 },
    );
    expect(next).toBe(0);
  });
});

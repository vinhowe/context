import { describe, expect, it } from "vitest";
import { parseByteRange } from "./range.js";

describe("parseByteRange", () => {
  it("returns null when header is absent", () => {
    expect(parseByteRange(undefined, 100)).toBeNull();
  });

  it("parses closed, open-ended, and suffix byte ranges", () => {
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=90-500", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=40-", 100)).toEqual({ start: 40, end: 99 });
    expect(parseByteRange("bytes=-12", 100)).toEqual({ start: 88, end: 99 });
    expect(parseByteRange("bytes=-500", 100)).toEqual({ start: 0, end: 99 });
  });

  it("rejects out-of-bounds or malformed ranges", () => {
    expect(parseByteRange("bytes=100-120", 100)).toBe("invalid");
    expect(parseByteRange("bytes=20-10", 100)).toBe("invalid");
    expect(parseByteRange("bytes=-0", 100)).toBe("invalid");
    expect(parseByteRange("bytes=-", 100)).toBe("invalid");
    expect(parseByteRange("items=0-5", 100)).toBe("invalid");
    expect(parseByteRange("bytes=0-1", 0)).toBe("invalid");
  });
});

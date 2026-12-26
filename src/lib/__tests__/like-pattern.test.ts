import { describe, expect, it } from "vitest";
import { escapeLikePattern } from "@/lib/like-pattern";

describe("escapeLikePattern", () => {
  it("leaves an ordinary email address unchanged", () => {
    expect(escapeLikePattern("jane.doe@example.com")).toBe("jane.doe@example.com");
  });

  it("makes wildcard characters literal so they cannot match other addresses", () => {
    expect(escapeLikePattern("%@example.com")).toBe("\\%@example.com");
    expect(escapeLikePattern("a_b@example.com")).toBe("a\\_b@example.com");
    expect(escapeLikePattern("a\\b")).toBe("a\\\\b");
  });
});

describe("quoteFilterValue", () => {
  it("keeps filter syntax typed into a search box inside the value", async () => {
    const { quoteFilterValue } = await import("@/lib/like-pattern");
    expect(quoteFilterValue("%smith,status.eq.active%")).toBe('"%smith,status.eq.active%"');
    expect(quoteFilterValue('a"b\\c')).toBe('"a\\"b\\\\c"');
  });
});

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

import { describe, expect, it } from "vitest";
import { isReportablePurchase } from "../purchase-analytics";

describe("paid order conversion reporting", () => {
  it("counts an explicitly paid live session", () => {
    expect(isReportablePurchase("paid", "cs_live_example")).toBe(true);
  });
  it("does not count sandbox payments", () => {
    expect(isReportablePurchase("paid", "cs_test_example")).toBe(false);
  });
  it("does not count unconfirmed or free sessions", () => {
    for (const status of [undefined, null, "unpaid", "open", "no_payment_required"]) {
      expect(isReportablePurchase(status, "cs_live_example")).toBe(false);
    }
  });
});
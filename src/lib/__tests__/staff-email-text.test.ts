import { describe, expect, it } from "vitest";
import { cleanStaffEmailText } from "@/lib/staff-email-text";

const opts = { label: "The message", maxLength: 2000, multiline: true };

describe("cleanStaffEmailText", () => {
  it("keeps an ordinary note, including line breaks", () => {
    expect(cleanStaffEmailText("Dear Oliver,\nYour report for JUNGARMA GROUP LTD. is attached.", opts)).toBe(
      "Dear Oliver,\nYour report for JUNGARMA GROUP LTD. is attached.",
    );
  });

  it("allows links to the company's own site", () => {
    expect(cleanStaffEmailText("See https://companieshousecyprus.com/account/orders", opts)).toContain(
      "companieshousecyprus.com/account/orders",
    );
  });

  it.each(["Pay here: https://evil.example/pay", "visit www.other-site.com now", "go to pay-now.xyz/abc"])(
    "refuses a link to another website: %s",
    (text) => {
      expect(() => cleanStaffEmailText(text, opts)).toThrow(/links to other websites/);
    },
  );

  it("removes markup and flattens a single-line description", () => {
    expect(cleanStaffEmailText("Extra <b>copy</b>\nfee", { label: "The description", maxLength: 200 })).toBe(
      "Extra bcopy/b fee",
    );
  });
});

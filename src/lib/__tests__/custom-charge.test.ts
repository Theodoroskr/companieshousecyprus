import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
import { customChargeTotals, validateStandalonePaymentLinkInput } from "@/lib/orders.server";

describe("custom charge totals", () => {
  it("adds 19% VAT when enabled", () => {
    expect(customChargeTotals(5000, true)).toEqual({ net: 5000, vat: 950, total: 5950 });
  });
  it("charges no VAT when disabled", () => {
    expect(customChargeTotals(5000, false)).toEqual({ net: 5000, vat: 0, total: 5000 });
  });
});

describe("standalone Structure Report Enhanced payment link validation", () => {
  it("normalises valid client details and calculates 19% VAT", () => {
    expect(
      validateStandalonePaymentLinkInput({
        fullName: "  Elena Costa ",
        email: " Elena@Example.com ",
        firm: " Costa Law ",
        companyName: " ACME LTD ",
        companyNumber: "he123456",
        netCents: 15000,
        applyVat: true,
      }),
    ).toEqual({
      fullName: "Elena Costa",
      email: "elena@example.com",
      firm: "Costa Law",
      companyName: "ACME LTD",
      companyNumber: "HE123456",
      net: 15000,
      vat: 2850,
      total: 17850,
    });
  });

  it("rejects empty name, invalid email, and invalid open prices", () => {
    expect(() =>
      validateStandalonePaymentLinkInput({ fullName: " ", email: "a@b.com", netCents: 5000, applyVat: true }),
    ).toThrow("Client name is required");
    expect(() =>
      validateStandalonePaymentLinkInput({ fullName: "Client", email: "bad-email", netCents: 5000, applyVat: true }),
    ).toThrow("A valid client email is required");
    expect(() =>
      validateStandalonePaymentLinkInput({ fullName: "Client", email: "a@b.com", netCents: 0, applyVat: true }),
    ).toThrow();
    expect(() =>
      validateStandalonePaymentLinkInput({ fullName: "Client", email: "a@b.com", netCents: -100, applyVat: true }),
    ).toThrow();
    expect(() =>
      validateStandalonePaymentLinkInput({ fullName: "Client", email: "a@b.com", netCents: 40, applyVat: false }),
    ).toThrow("Amount must be at least €0.50");
  });
});

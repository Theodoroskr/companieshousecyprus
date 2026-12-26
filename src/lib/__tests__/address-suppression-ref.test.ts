import { describe, expect, it } from "vitest";
import { formatOfficialCompanyNumber, parseCompanyRef } from "@/lib/address-suppressions.server";

describe("parseCompanyRef", () => {
  it("reads HE and bare numbers as company registrations", () => {
    expect(parseCompanyRef("HE486942")).toEqual({ regNumber: "486942", typeCode: "C" });
    expect(parseCompanyRef(" 486942 ")).toEqual({ regNumber: "486942", typeCode: "C" });
  });

  it.each([
    ["EE123456", "B"],
    ["AE12345", "O"],
    ["P12345", "P"],
    ["BN12345", "N"],
  ])("reads official number %s using its stored type", (input, typeCode) => {
    expect(parseCompanyRef(input)).toEqual({ regNumber: input.replace(/^[A-Z]+/, ""), typeCode });
  });

  it("keeps accepting stored type prefixes and name slugs", () => {
    expect(parseCompanyRef("B123456")).toEqual({ regNumber: "123456", typeCode: "B" });
    expect(parseCompanyRef("some-company-he486942")).toEqual({ slug: "some-company-he486942" });
  });

  it.each([
    "blue-sky-ltd-he486942",
    "cyprus-holdings-ltd-he486942",
    "nicosia-investments-ltd-he486942",
    "olympic-trading-ltd-he486942",
    "panos-enterprises-ltd-he486942",
  ])("looks up the name slug %s instead of a different registration type", (slug) => {
    expect(parseCompanyRef(slug)).toEqual({ slug });
  });
});

describe("formatOfficialCompanyNumber", () => {
  it.each([
    ["C", 486942, "HE486942"],
    ["B", 123456, "EE123456"],
    ["O", 12345, "AE12345"],
    ["P", 12345, "P12345"],
    ["N", 12345, "BN12345"],
  ])("formats stored type %s with its official prefix", (typeCode, regNumber, expected) => {
    expect(formatOfficialCompanyNumber(typeCode, regNumber)).toBe(expected);
  });
});

describe("findCompanyForSuppression", () => {
  it.each(["x,reg_number.gt.0", "a),or(slug.neq.b", "blue sky", "he486942.or"])(
    "does not look up %s, which is not a company page link",
    async (ref) => {
      const { findCompanyForSuppression } = await import("@/lib/address-suppressions.server");
      await expect(findCompanyForSuppression(ref)).resolves.toBeNull();
    },
  );
});

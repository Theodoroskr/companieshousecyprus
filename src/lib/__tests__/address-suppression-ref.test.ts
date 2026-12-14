import { describe, expect, it } from "vitest";
import { parseCompanyRef } from "@/lib/address-suppressions.server";

describe("parseCompanyRef", () => {
  it("reads an HE number as a company registration", () => {
    expect(parseCompanyRef("HE486942")).toEqual({ regNumber: "486942", typeCode: "C" });
    expect(parseCompanyRef(" 486942 ")).toEqual({ regNumber: "486942", typeCode: "C" });
  });
});

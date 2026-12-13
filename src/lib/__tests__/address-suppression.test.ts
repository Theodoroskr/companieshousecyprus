import { describe, expect, it } from "vitest";
import { hasAddressSuppression, resolveAddressDisplay } from "@/lib/format";
import { companyOrganizationJsonLd } from "@/lib/seo/company-jsonld";

const publicAddress = "Tersefanou, 7562, Larnaca";

describe("approved residential address suppression", () => {
  it("shows only the approved locality address, never a raw or Greek fallback", () => {
    const display = resolveAddressDisplay({
      address_display_override: publicAddress,
      address_full: "Private street, 23, Private building, House 11",
      street: "Private street, 23",
      building: "Private building, House 11",
    });
    expect(display?.primary).toBe(publicAddress);
    expect(display?.secondary).toBeNull();
  });

  it("excludes a locality-only suppression from same-registered-office matching", () => {
    expect(hasAddressSuppression({ address_display_override: publicAddress })).toBe(true);
    expect(hasAddressSuppression({ address_display_override: null })).toBe(false);
    expect(hasAddressSuppression({ address_display_override: "" })).toBe(false);
  });

  it("keeps normal registered-office display unchanged", () => {
    expect(resolveAddressDisplay({ address_full: "Example Road, 10, Nicosia" })?.primary)
      .toBe("Example Road, 10, Nicosia");
  });

  it("publishes only the sanitized address in company structured data", () => {
    const schema = companyOrganizationJsonLd({
      name: "J.B. AVIATION MAINTENANCE CONSULTING LTD",
      addressFull: publicAddress,
      street: null,
      building: null,
      locality: "Tersefanou",
      postcode: "7562",
      district_en: "Larnaca",
    }, "j-b-aviation-maintenance-consulting-ltd-he441203");
    expect(schema.address).toMatchObject({
      streetAddress: publicAddress,
      addressLocality: "Tersefanou",
      postalCode: "7562",
      addressRegion: "Larnaca",
    });
  });
});
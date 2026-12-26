import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { normaliseCompanyKey, OFFICIAL_PREFIX } from "@/lib/registrar-mapping";

function adminClient() {
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!url || !key) throw new Error("Missing Supabase service credentials");
  return createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const COLS = "slug, name, reg_number, type_code, address_full, address_display_override, locality, postcode, district_en";

export type AddressCompany = {
  slug: string;
  name: string;
  officialNo: string;
  address: string | null;
  override: string | null;
  suggestedCity: string | null;
};

export function formatOfficialCompanyNumber(typeCode: string | null, regNumber: number | null): string {
  const prefix = OFFICIAL_PREFIX[typeCode ?? ""] ?? typeCode ?? "";
  return `${prefix}${regNumber ?? ""}`;
}

function toDto(r: {
  slug: string; name: string; reg_number: number | null; type_code: string | null; address_full: string | null;
  address_display_override: string | null; locality: string | null; postcode: string | null; district_en: string | null;
}): AddressCompany {
  return {
    slug: r.slug,
    name: r.name,
    officialNo: formatOfficialCompanyNumber(r.type_code, r.reg_number),
    address: r.address_full,
    override: r.address_display_override?.trim() || null,
    suggestedCity: [r.locality, r.district_en].filter(Boolean).join(", ") || null,
  };
}

/** Accepts an official Registrar number, a stored company number or a name slug. */
export function parseCompanyRef(input: string): { regNumber?: string; typeCode?: string; slug?: string } {
  const value = input.trim();
  const v = value.toUpperCase();
  const isRegistration = /^(?:(?:HE|AE|EE|BN|B|C|P|O|N)\s*)?\d[\d\s]*$/.test(v);
  if (isRegistration) {
    const key = normaliseCompanyKey("", /^\d[\d\s]*$/.test(v) ? `HE${v}` : v);
    if (key) return { regNumber: String(key.regNumber), typeCode: key.typeCode };
  }
  return { slug: value.toLowerCase() };
}

export async function listAddressSuppressions(): Promise<AddressCompany[]> {
  const { data, error } = await adminClient().from("companies").select(COLS)
    .not("address_display_override", "is", null).neq("address_display_override", "").limit(500);
  if (error) throw new Error(error.message);
  return (data ?? []).map(toDto);
}

export async function findCompanyForSuppression(ref: string): Promise<AddressCompany | null> {
  const p = parseCompanyRef(ref);
  // A page-link slug only ever contains letters, digits and hyphens. Anything
  // else is not a company reference and must not reach the lookup filter.
  if (p.slug !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p.slug)) return null;
  let q = adminClient().from("companies").select(COLS).limit(1);
  q = p.slug ? q.or(`slug.eq.${p.slug},canonical_slug.eq.${p.slug}`) : q.eq("reg_number", Number(p.regNumber)).eq("type_code", p.typeCode!);
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toDto(data) : null;
}

export async function setAddressSuppression(slug: string, publicAddress: string) {
  const value = publicAddress.trim();
  if (!value) throw new Error("Enter the public address to show (e.g. the city).");
  const { error } = await adminClient().from("companies").update({ address_display_override: value }).eq("slug", slug);
  if (error) throw new Error(error.message);
  return { ok: true };
}

/** Lifting stops masking; street details return with the next registry import. */
export async function liftAddressSuppression(slug: string) {
  const { error } = await adminClient().from("companies").update({ address_display_override: "" }).eq("slug", slug);
  if (error) throw new Error(error.message);
  return { ok: true };
}

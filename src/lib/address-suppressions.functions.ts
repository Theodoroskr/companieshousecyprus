import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function admin(userId: string) {
  const { assertAdmin } = await import("@/lib/admin.server");
  await assertAdmin(userId);
  return import("@/lib/address-suppressions.server");
}

export const listMaskedAddresses = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await admin(context.userId)).listAddressSuppressions());

export const findCompanyAddress = createServerFn({ method: "GET" })
  .inputValidator((d) => z.object({ ref: z.string().trim().min(1).max(200) }).parse(d))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => (await admin(context.userId)).findCompanyForSuppression(data.ref));

export const maskCompanyAddress = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ slug: z.string().min(1), publicAddress: z.string().trim().min(1).max(200) }).parse(d))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => (await admin(context.userId)).setAddressSuppression(data.slug, data.publicAddress));

export const unmaskCompanyAddress = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ slug: z.string().min(1) }).parse(d))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => (await admin(context.userId)).liftAddressSuppression(data.slug));

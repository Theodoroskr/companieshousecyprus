import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { CompanyImportRow, OfficialImportRow } from "@/lib/registrar-mapping";

export type ImportKind = "companies" | "officials";

export const getAdminContext = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const mod = await import("@/lib/admin.server");
    const { isAdmin, adminCount } = await mod.readAdminContext(context.userId);
    const { isSupport } = await mod.readStaffContext(context.userId);
    return { userId: context.userId, isAdmin, isSupport, adminCount };
  });

export const claimFirstAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { claimFirstAdminForUser } = await import("@/lib/admin.server");
    return claimFirstAdminForUser(context.userId);
  });

export const getImportStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertAdmin, readStats } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return readStats();
  });

export const startImportRun = createServerFn({ method: "POST" })
  .inputValidator((data: { kind: ImportKind; mode: string; filename: string }) => data)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, createRun } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return createRun({ ...data, userId: context.userId });
  });

export const importCompanyBatch = createServerFn({ method: "POST" })
  .inputValidator((data: { runId: string; rows: CompanyImportRow[] }) => data)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, upsertCompanies } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return upsertCompanies(data.runId, data.rows);
  });

export const importOfficialsBatch = createServerFn({ method: "POST" })
  .inputValidator((data: { runId: string; rows: OfficialImportRow[] }) => data)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, insertOfficials } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return insertOfficials(data.runId, data.rows);
  });

/** Admin-only: state of the search-engine notification job. */
export const getIndexNowJobStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertAdmin } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    const { getIndexNowStatus } = await import("@/lib/indexnow.server");
    return getIndexNowStatus();
  });

export const refreshOfficialsCount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertAdmin, runRefreshOfficialsCount } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return runRefreshOfficialsCount();
  });

export const finishImportRun = createServerFn({ method: "POST" })
  .inputValidator((data: { runId: string; status: "completed" | "failed"; message?: string }) => data)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, closeRun } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return closeRun(data.runId, data.status, data.message ?? null);
  });

export const listImportRuns = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertAdmin, readRuns } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return readRuns();
  });

export const startServerImport = createServerFn({ method: "POST" })
  .inputValidator(
    (data: { kind: ImportKind; mode: string; filename: string; storagePath: string; fileSize: number }) => data,
  )
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, startServerImport: start } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return start({ ...data, userId: context.userId });
  });

export const processImportChunk = createServerFn({ method: "POST" })
  .inputValidator((data: { runId: string }) => data)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, processOfficialsChunk } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return processOfficialsChunk(data.runId);
  });

export const listUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertAdmin, listUserAccounts } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return listUserAccounts();
  });

export const resendVerification = createServerFn({ method: "POST" })
  .inputValidator((data: { userId: string }) => {
    if (typeof data?.userId !== "string" || !/^[0-9a-f-]{36}$/i.test(data.userId)) throw new Error("Invalid user");
    return { userId: data.userId };
  })
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, resendUserVerification } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return resendUserVerification(data.userId);
  });

export const updateUserRole = createServerFn({ method: "POST" })
  .inputValidator((data: { userId: string; role: "admin" | "client" | "support"; grant: boolean }) => data)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, setUserRole } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return setUserRole({ ...data, actorId: context.userId });
  });

export const getUserUsage = createServerFn({ method: "GET" })
  .inputValidator((data: { from?: string | null; to?: string | null; company?: string | null }) => data ?? {})
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, readUserUsage } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return readUserUsage(data ?? {});
  });

export const getSitemapMonitorHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertAdmin } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    const { readSitemapMonitorHistory } = await import("@/lib/sitemap-monitor.server");
    return readSitemapMonitorHistory(20);
  });

export const diagnoseCompanyNumber = createServerFn({ method: "POST" })
  .inputValidator((data: { number: string }) => data)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { assertAdmin, diagnoseCompanyKey } = await import("@/lib/admin.server");
    await assertAdmin(context.userId);
    return diagnoseCompanyKey(data.number);
  });

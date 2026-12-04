/** Conversion reporting never treats missing status, free or sandbox sessions as paid orders. */
export function isReportablePurchase(status: unknown, sessionId: string): boolean {
  return status === "paid" && sessionId.startsWith("cs_live_");
}
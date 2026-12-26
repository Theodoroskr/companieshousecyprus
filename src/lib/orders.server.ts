import { stripInternalScores } from "@/lib/sanctions/snapshot";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { PRODUCTS } from "@/lib/products";
import { priceBreakdown } from "@/lib/pricing";

/** Products fulfilled through API4ALL. */
export { A4A_PRODUCT_KIND } from "@/lib/api4all-codes";
import { A4A_PRODUCT_KIND, pickCompanyCode, registrationCandidates } from "@/lib/api4all-codes";

function ordersClient() {
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!url || !key) throw new Error("Missing Supabase service credentials");
  const isNewKey = key.startsWith("sb_secret_") || key.startsWith("sb_publishable_");
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, storage: undefined },
    global: {
      fetch: (input, init) => {
        const headers = new Headers(
          typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
        );
        if (init?.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v));
        if (isNewKey && headers.get("Authorization") === `Bearer ${key}`) headers.delete("Authorization");
        headers.set("apikey", key);
        return fetch(input, { ...init, headers });
      },
    },
  });
}

const cents = (value: number) => Math.round(value * 100);

function randomToken(bytes = 24) {
  const array = new Uint8Array(bytes);
  crypto.getRandomValues(array);
  return [...array].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function makeReference() {
  const stamp = Date.now().toString(36).toUpperCase().slice(-6);
  const suffix = randomToken(2).toUpperCase();
  return `CHC-${stamp}-${suffix}`;
}

export type PlaceOrderInput = {
  fullName: string;
  email: string;
  firm?: string | null;
  vatNumber?: string | null;
  phone?: string | null;
  notes?: string | null;
  userId?: string | null;
  items: {
    productSlug: string;
    companySlug: string | null;
    companyName: string | null;
    companyNumber: string | null;
    quantity: number;
    apostille?: boolean;
  }[];
};

export async function placeOrder(input: PlaceOrderInput) {
  const supabase = ordersClient();
  const rows = input.items
    .map((item) => {
      const product = PRODUCTS.find((candidate) => candidate.slug === item.productSlug);
      if (!product) return null;
      const quantity = Math.min(20, Math.max(1, Math.round(item.quantity || 1)));
      const apostille = item.apostille === true;
      const breakdown = priceBreakdown(product, quantity, { apostille });
      return {
        product,
        quantity,
        apostille: breakdown.apostilleFee > 0,
        breakdown,
        companySlug: item.companySlug?.slice(0, 200) ?? null,
        companyName: item.companyName?.slice(0, 300) ?? null,
        companyNumber: item.companyNumber?.slice(0, 40) ?? null,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  if (rows.length === 0) throw new Error("Your basket is empty.");

  const subtotal = rows.reduce((sum, row) => sum + row.breakdown.documentPrice, 0);
  const serviceFee = rows.reduce((sum, row) => sum + row.breakdown.serviceFee, 0);
  const apostilleFee = rows.reduce((sum, row) => sum + row.breakdown.apostilleFee, 0);
  // VAT comes from the per-item breakdown: certificates are outside VAT, only
  // the service fee, apostille and report content are taxable. Never re-apply a
  // flat rate over the whole basket — that taxed certificates too.
  const vat = Math.round(rows.reduce((sum, row) => sum + row.breakdown.vat, 0) * 100) / 100;
  const total = Math.round(rows.reduce((sum, row) => sum + row.breakdown.total, 0) * 100) / 100;

  // Safeguard: if the same customer re-submits an identical basket that is still
  // awaiting payment, reuse that order instead of creating a duplicate.
  const fingerprint = (
    items: {
      product_slug: string;
      company_slug: string | null;
      company_number: string | null;
      quantity: number;
      apostille: boolean;
    }[],
  ) =>
    items
      .map(
        (item) =>
          `${item.product_slug}|${item.company_slug ?? ""}|${item.company_number ?? ""}|${item.quantity}|${item.apostille ? 1 : 0}`,
      )
      .sort()
      .join("~");

  const wanted = fingerprint(
    rows.map((row) => ({
      product_slug: row.product.slug,
      company_slug: row.companySlug,
      company_number: row.companyNumber,
      quantity: row.quantity,
      apostille: row.apostille,
    })),
  );

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data: existingOrders } = await supabase
    .from("orders")
    .select(
      "id, reference, access_token, total_cents, order_items(product_slug, company_slug, company_number, quantity, apostille)",
    )
    .eq("email", input.email.trim().slice(0, 200))
    .eq("status", "awaiting_payment")
    .is("paid_at", null)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(10);

  const reusable = (existingOrders ?? []).find(
    (order) =>
      order.total_cents === cents(total) &&
      fingerprint((order.order_items ?? []) as never) === wanted,
  );

  if (reusable?.access_token) {
    await supabase
      .from("orders")
      .update({
        user_id: input.userId?.trim() || null,
        full_name: input.fullName.trim().slice(0, 200),
        firm: input.firm?.trim().slice(0, 200) || null,
        vat_number: input.vatNumber?.trim().slice(0, 40) || null,
        phone: input.phone?.trim().slice(0, 60) || null,
        notes: input.notes?.trim().slice(0, 2000) || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", reusable.id);
    return { reference: reusable.reference, token: reusable.access_token };
  }

  const reference = makeReference();
  const accessToken = randomToken();


  const { data: order, error } = await supabase
    .from("orders")
    .insert({
      reference,
      access_token: accessToken,
      user_id: input.userId?.trim() || null,
      full_name: input.fullName.trim().slice(0, 200),
      email: input.email.trim().slice(0, 200),
      firm: input.firm?.trim().slice(0, 200) || null,
      vat_number: input.vatNumber?.trim().slice(0, 40) || null,
      phone: input.phone?.trim().slice(0, 60) || null,
      notes: input.notes?.trim().slice(0, 2000) || null,
      subtotal_cents: cents(subtotal),
      service_fee_cents: cents(serviceFee),
      apostille_fee_cents: cents(apostilleFee),
      vat_cents: cents(vat),
      total_cents: cents(total),
      status: "awaiting_payment",
    })
    .select("id, reference, access_token")
    .single();

  if (error || !order) throw new Error(error?.message ?? "Could not create the order");

  const { error: itemsError } = await supabase.from("order_items").insert(
    rows.map((row) => ({
      order_id: order.id,
      product_slug: row.product.slug,
      product_name: row.product.name,
      company_slug: row.companySlug,
      company_name: row.companyName,
      company_number: row.companyNumber,
      quantity: row.quantity,
      document_price_cents: cents(row.breakdown.documentPrice),
      service_fee_cents: cents(row.breakdown.serviceFee),
      apostille: row.apostille,
      apostille_fee_cents: cents(row.breakdown.apostilleFee),
      vat_cents: cents(row.breakdown.vat),
      total_cents: cents(row.breakdown.total),
      a4a_kind: A4A_PRODUCT_KIND[row.product.slug] ?? null,
      fulfilment_status: "pending",
    })),
  );
  if (itemsError) throw new Error(itemsError.message);

  // No email here: the order is not confirmed until payment succeeds. The
  // confirmation + receipt go out from markOrderPaid(); unpaid baskets get a
  // single "can we help?" follow-up from the scheduled reminder job.


  return { reference: order.reference, token: order.access_token };
}

const ORDER_COLUMNS =
  "id, reference, status, full_name, email, firm, vat_number, phone, notes, subtotal_cents, service_fee_cents, apostille_fee_cents, vat_cents, total_cents, charged_subtotal_cents, charged_tax_cents, charged_total_cents, charged_currency, created_at, updated_at, due_date, delivered_at";
const ITEM_COLUMNS =
  "id, product_slug, product_name, company_slug, company_name, company_number, quantity, document_price_cents, service_fee_cents, apostille, apostille_fee_cents, vat_cents, total_cents, a4a_kind, a4a_code, fulfilment_status, fulfilment_message, delivered_at, due_date, document_path, document_name, document_size, screening_outcome, order_documents(id, name, size_bytes, content_type, created_at, path)";

export async function readOrder(reference: string, token: string) {
  const supabase = ordersClient();
  const { data: order, error } = await supabase
    .from("orders")
    .select(ORDER_COLUMNS)
    .eq("reference", reference.trim().toUpperCase())
    .eq("access_token", token.trim())
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!order) return null;

  const { data: items, error: itemsError } = await supabase
    .from("order_items")
    .select(`${ITEM_COLUMNS}, report_json`)
    .eq("order_id", order.id)
    .order("created_at", { ascending: true });
  if (itemsError) throw new Error(itemsError.message);

  return {
    order,
    items: (items ?? []).map((item) => {
      const { report_json, ...rest } = item;
      return {
        ...rest,
        hasReport: report_json !== null && report_json !== undefined,
        reportJson:
          item.fulfilment_status === "delivered" && report_json
            ? JSON.stringify(stripInternalScores(report_json), null, 2)
            : null,
      };
    }),
  };
}

export async function listOrders(limit = 2000) {
  const supabase = ordersClient();
  const { data, error } = await supabase
    .from("orders")
    .select(`${ORDER_COLUMNS}, order_items(${ITEM_COLUMNS})`)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function setOrderStatus(reference: string, status: string) {
  const supabase = ordersClient();
  const patch: { status: string; delivered_at?: string | null } = { status };

  const { data: existing } = await supabase
    .from("orders")
    .select("id, reference, access_token, full_name, email, status, delivered_at")
    .eq("reference", reference)
    .maybeSingle();

  // The delivery date follows the status automatically.
  if (status === "delivered") {
    if (!existing?.delivered_at) patch.delivered_at = new Date().toISOString();
  } else {
    patch.delivered_at = null;
  }

  const { error } = await supabase.from("orders").update(patch).eq("reference", reference);
  if (error) throw new Error(error.message);

  // Notify the client the first time an order is marked delivered.
  if (status === "delivered" && existing && existing.status !== "delivered") {
    await notifyOrderDelivered(existing.id, {
      reference: existing.reference,
      access_token: existing.access_token,
      full_name: existing.full_name,
      email: existing.email,
    });
  }

  return { ok: true as const };
}

/**
 * Support tool: re-send the delivered-order email (with fresh 7-day download
 * links) for an order the client cannot reach in the portal.
 */
export async function resendOrderDocuments(reference: string, note?: string | null) {
  const supabase = ordersClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id, reference, access_token, full_name, email")
    .eq("reference", reference.trim())
    .maybeSingle();
  if (!order) throw new Error("Order not found");
  if (!order.email) throw new Error("This order has no email address");
  const result = await notifyOrderDelivered(order.id, {
    reference: order.reference,
    access_token: order.access_token,
    full_name: order.full_name,
    email: order.email,
  }, { note: note?.trim().slice(0, 2000) || null, resendKey: Date.now().toString(36) });
  if (!result.ok) throw new Error(result.error ?? "The email could not be sent");
  if (result.documents === 0) throw new Error("This order has no uploaded documents to send");
  return {
    emailed: true as const,
    to: order.email,
    documents: result.documents,
    unavailable: result.unavailable,
  };
}

/** Collect every uploaded document for an order, sign it, and email the client. */
async function notifyOrderDelivered(
  orderId: string,
  order: { reference: string; access_token?: string | null; full_name?: string | null; email?: string | null },
  options: { note?: string | null; resendKey?: string | null } = {},
): Promise<{ ok: boolean; error?: string; documents: number; unavailable: number }> {
  try {
    const supabase = ordersClient();
    const { data: items } = await supabase
      .from("order_items")
      .select("product_name, company_name, company_number")
      .eq("order_id", orderId);
    const { data: docs } = await supabase
      .from("order_documents")
      .select("name, path, created_at")
      .eq("order_id", orderId)
      .order("created_at", { ascending: true });

    const documents = await Promise.all(
      (docs ?? []).map(async (doc) => ({
        name: doc.name,
        url: await signOrderDocument(doc.path, 60 * 60 * 24 * 7).catch(() => null),
      })),
    );

    const { sendOrderDeliveredEmail } = await import("@/lib/order-emails.server");
    await sendOrderDeliveredEmail(order, documents, items ?? [], options);
    return {
      ok: true,
      documents: documents.length,
      unavailable: documents.filter((d) => !d.url).length,
    };
  } catch (error) {
    console.error("Delivered notification failed", order.reference, error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Unknown error",
      documents: 0,
      unavailable: 0,
    };
  }
}



/* ------------------------------------------------------------------ */
/* API4ALL JSON reports → branded, reviewable deliverables             */
/* ------------------------------------------------------------------ */

const REPORT_ITEM_COLUMNS =
  "id, order_id, product_name, company_name, company_number, a4a_kind, fulfilment_status, delivered_at, report_json";


/** Admin: parsed report for review, whatever the fulfilment state. */
export async function reportForReview(itemId: string) {
  const supabase = ordersClient();
  const { data: item } = await supabase
    .from("order_items")
    .select(REPORT_ITEM_COLUMNS)
    .eq("id", itemId)
    .maybeSingle();
  if (!item) throw new Error("Order item not found");

  const { data: order } = await supabase
    .from("orders")
    .select("reference, full_name, email")
    .eq("id", item.order_id)
    .maybeSingle();

  const { parseReport } = await import("@/lib/reports/parser");
  const kind: "structure" | "credit" = item.a4a_kind === "credit" ? "credit" : "structure";
  return {
    report: parseReport(item.report_json, kind),
    meta: {
      itemId: item.id,
      reference: order?.reference ?? "—",
      customer: order?.full_name ?? null,
      email: order?.email ?? null,
      productName: item.product_name,
      companyName: item.company_name,
      companyNumber: item.company_number,
      fulfilmentStatus: item.fulfilment_status,
      deliveredAt: item.delivered_at,
    },
  };
}

/** Client portal: parsed report for an item the caller owns, once released. */
export async function reportForOwner(itemId: string, userId: string, email: string) {
  const supabase = ordersClient();
  const { data: item } = await supabase
    .from("order_items")
    .select(`${REPORT_ITEM_COLUMNS}, orders!inner(reference, user_id, email)`)
    .eq("id", itemId)
    .maybeSingle();
  const owner = (item as { orders?: { reference: string; user_id: string | null; email: string | null } } | null)?.orders;
  if (!item || !owner) throw new Error("Report not found");
  const mine =
    (owner.user_id && owner.user_id === userId) ||
    (owner.email ?? "").toLowerCase() === email.trim().toLowerCase();
  if (!mine) throw new Error("Report not found");
  if (item.fulfilment_status !== "delivered") throw new Error("This report is still being finalised by our team.");

  const { parseReport } = await import("@/lib/reports/parser");
  const kind: "structure" | "credit" = item.a4a_kind === "credit" ? "credit" : "structure";
  const report = parseReport(item.report_json, kind);
  if (!report) throw new Error("Report not found");
  return {
    report,
    meta: {
      itemId: item.id,
      reference: owner.reference,
      productName: item.product_name,
      companyName: item.company_name,
      companyNumber: item.company_number,
      deliveredAt: item.delivered_at,
    },
  };
}

/** Admin: release a reviewed report to the client and email them. */
export async function releaseOrderItemReport(itemId: string, notify = true) {
  const supabase = ordersClient();
  const { data: item } = await supabase
    .from("order_items")
    .select("id, order_id, product_name, company_name, company_number, fulfilment_status, report_json")
    .eq("id", itemId)
    .maybeSingle();
  if (!item) throw new Error("Order item not found");
  if (!item.report_json) throw new Error("There is no report stored for this line yet");

  const deliveredAt = new Date().toISOString();
  const { error } = await supabase
    .from("order_items")
    .update({
      fulfilment_status: "delivered",
      fulfilment_message: null,
      delivered_at: deliveredAt,
      a4a_next_attempt_at: null,
    })
    .eq("id", item.id);
  if (error) throw new Error(error.message);

  const { data: siblings } = await supabase
    .from("order_items")
    .select("fulfilment_status")
    .eq("order_id", item.order_id);
  const allDelivered = (siblings ?? []).every((row) => row.fulfilment_status === "delivered");

  const { data: order } = await supabase
    .from("orders")
    .select("id, reference, full_name, email")
    .eq("id", item.order_id)
    .maybeSingle();

  if (order && allDelivered) {
    await supabase.from("orders").update({ status: "delivered", delivered_at: deliveredAt }).eq("id", order.id);
  }

  if (order && notify) {
    try {
      const { sendDocumentReadyEmail } = await import("@/lib/order-emails.server");
      await sendDocumentReadyEmail(
        { reference: order.reference, full_name: order.full_name, email: order.email },
        {
          product_name: item.product_name,
          company_name: item.company_name,
          company_number: item.company_number,
          document_name: `${item.product_name} — available in your client portal`,
        },
      );
    } catch (emailError) {
      console.error("Report release email failed", order.reference, emailError);
    }
  }

  return { ok: true as const, notified: order ? notify : false };
}

import { AUTO_CONFIRM_DECISION_SOURCE } from "@/lib/sanctions/screening-rules";

export const SANCTIONS_SNAPSHOT_SLUG = "sanctions-risk-snapshot";

/**
 * Run the entity-only Sanctions Risk Snapshot for one order item and store the
 * customer payload. Individuals are never screened (see screening-scope).
 */
export async function fulfilSanctionsSnapshotItem(itemId: string) {
  const supabase = ordersClient();
  const { data: item, error } = await supabase
    .from("order_items")
    .select("id, order_id, product_slug, company_slug, company_name, company_number, fulfilment_status")
    .eq("id", itemId)
    .single();
  if (error || !item) throw new Error(error?.message ?? "Order item not found");
  if (item.product_slug !== SANCTIONS_SNAPSHOT_SLUG) throw new Error("This line is not a sanctions snapshot");

  const fail = async (message: string) => {
    await supabase
      .from("order_items")
      .update({ fulfilment_status: "failed", fulfilment_message: message.slice(0, 900) })
      .eq("id", item.id);
    const { sendOrderItemFailedAlert } = await import("@/lib/order-emails.server");
    await sendOrderItemFailedAlert(item.id, message);
    return { ok: false as const, message };
  };

  if (!item.company_slug) {
    return fail("No Cyprus register company was linked to this line — our team will confirm the company and rerun the screening.");
  }

  try {
    const { buildSanctionsSnapshot } = await import("@/lib/sanctions/snapshot.server");
    const snapshot = await buildSanctionsSnapshot(supabase as never, item.company_slug, null);

    // Auto-confirmation rule: when every live candidate has already been
    // decided by the identifier rule (official identifier matched exactly, no
    // conflicting attributes), no analyst review is required and the report is
    // released to the customer immediately.
    const liveCandidates = snapshot.runs
      .flatMap((r) => r.candidates)
      .filter((c) => c.classification !== "rejected");
    const autoConfirmed = liveCandidates.filter(
      (c) => c.analystDecision?.decisionSource === AUTO_CONFIRM_DECISION_SOURCE,
    );
    const pendingReview = liveCandidates.filter((c) => !c.analystDecision);
    const bypassReview = autoConfirmed.length > 0 && pendingReview.length === 0;

    await supabase
      .from("order_items")
      .update({
        report_json: snapshot as never,
        screening_outcome: snapshot.outcome,
        fulfilment_status: bypassReview ? "processing" : "awaiting_review",
        fulfilment_message: bypassReview
          ? "Sanctions screening completed — match auto-confirmed on an official identifier."
          : "Sanctions screening completed — awaiting analyst review before release.",
        delivered_at: null,
      })
      .eq("id", item.id);

    if (bypassReview) await releaseOrderItemReport(item.id, true);

    return { ok: true as const, outcome: snapshot.outcome, autoConfirmed: bypassReview };
  } catch (screeningError) {
    return fail(screeningError instanceof Error ? screeningError.message : "Screening failed");
  }
}

/** Admin: stored snapshot for review, whatever the fulfilment state. */
export async function snapshotForReview(itemId: string) {
  const supabase = ordersClient();
  const { data: item } = await supabase
    .from("order_items")
    .select("id, order_id, product_name, product_slug, company_name, company_number, fulfilment_status, delivered_at, report_json")
    .eq("id", itemId)
    .maybeSingle();
  if (!item || item.product_slug !== SANCTIONS_SNAPSHOT_SLUG) throw new Error("Snapshot not found");
  const { data: order } = await supabase.from("orders").select("reference, full_name, email").eq("id", item.order_id).maybeSingle();
  return {
    snapshot: stripInternalScores((item.report_json ?? null) as import("@/lib/sanctions/snapshot").SanctionsSnapshot | null),
    meta: {
      itemId: item.id,
      reference: order?.reference ?? "—",
      customer: order?.full_name ?? null,
      email: order?.email ?? null,
      productName: item.product_name,
      companyName: item.company_name,
      companyNumber: item.company_number,
      fulfilmentStatus: item.fulfilment_status,
      deliveredAt: item.delivered_at,
    },
  };
}

/** Client portal: stored snapshot for an item the caller owns, once released. */
export async function snapshotForOwner(itemId: string, userId: string, email: string) {
  const supabase = ordersClient();
  const { data: item } = await supabase
    .from("order_items")
    .select("id, product_name, product_slug, company_name, company_number, fulfilment_status, delivered_at, report_json, orders!inner(reference, user_id, email)")
    .eq("id", itemId)
    .maybeSingle();
  const owner = (item as { orders?: { reference: string; user_id: string | null; email: string | null } } | null)?.orders;
  if (!item || !owner || item.product_slug !== SANCTIONS_SNAPSHOT_SLUG) throw new Error("Snapshot not found");
  const mine =
    (owner.user_id && owner.user_id === userId) || (owner.email ?? "").toLowerCase() === email.trim().toLowerCase();
  if (!mine) throw new Error("Snapshot not found");
  if (item.fulfilment_status !== "delivered") throw new Error("This screening is still being finalised by our team.");
  if (!item.report_json) throw new Error("Snapshot not found");
  return {
    snapshot: stripInternalScores(item.report_json as unknown as import("@/lib/sanctions/snapshot").SanctionsSnapshot),
    meta: {
      itemId: item.id,
      reference: owner.reference,
      productName: item.product_name,
      companyName: item.company_name,
      companyNumber: item.company_number,
      deliveredAt: item.delivered_at,
    },
  };
}

/** Pull the report from API4ALL for one order item and store it. */
export async function fulfilOrderItem(itemId: string) {
  const supabase = ordersClient();
  const { data: item, error } = await supabase
    .from("order_items")
    .select("id, order_id, product_slug, company_slug, company_number, a4a_kind, a4a_code")
    .eq("id", itemId)
    .single();
  if (error || !item) throw new Error(error?.message ?? "Order item not found");

  const kind = (item.a4a_kind ?? A4A_PRODUCT_KIND[item.product_slug]) as "structure" | "credit" | undefined;
  if (!kind) throw new Error("This product is not fulfilled through API4ALL");

  const { fetchReport, searchByRegistration, createOrder } = await import("@/lib/api4all.server");

  const { data: parentOrder } = await supabase
    .from("orders")
    .select("reference")
    .eq("id", item.order_id)
    .maybeSingle();


  const fail = async (message: string) => {
    await supabase
      .from("order_items")
      .update({ fulfilment_status: "failed", fulfilment_message: message.slice(0, 900) })
      .eq("id", item.id);
    const { sendOrderItemFailedAlert } = await import("@/lib/order-emails.server");
    await sendOrderItemFailedAlert(item.id, message);
    return { ok: false as const, message };
  };

  // Resolve the API4ALL company code (e.g. CY00001234406861) for this registration
  // number (e.g. C4404): stored on the item → cached on the company → live lookup.
  let code = item.a4a_code;
  const regNo = item.company_number?.trim() ?? "";

  if (!code && item.company_slug) {
    const { data: company } = await supabase
      .from("companies")
      .select("a4a_code")
      .eq("slug", item.company_slug)
      .maybeSingle();
    code = company?.a4a_code ?? null;
  }

  if (!code) {
    if (!regNo) return fail("No registration number stored for this item");
    const candidates = registrationCandidates(regNo);
    try {
      for (const candidate of candidates) {
        const hits = await searchByRegistration(candidate);
        code = pickCompanyCode(hits, candidate);
        if (code) break;
      }
    } catch (searchError) {
      return fail(searchError instanceof Error ? searchError.message : "API4ALL search failed");
    }
    if (!code) return fail(`API4ALL has no company code for ${regNo} (tried ${candidates.join(", ")})`);

    if (item.company_slug) {
      await supabase.from("companies").update({ a4a_code: code }).eq("slug", item.company_slug);
    }
  }


  // Always place a fresh-investigation order with API4ALL, then pull the report.
  const reference = `${parentOrder?.reference ?? "CHC"}-${item.id.slice(0, 8)}`;
  let placement: unknown = null;
  try {
    placement = await createOrder({ kind, code, reference });
  } catch (orderError) {
    return fail(
      orderError instanceof Error ? orderError.message : "API4ALL order placement failed",
    );
  }

  try {
    const report = await fetchReport(kind, code);
    await supabase
      .from("order_items")
      .update({
        a4a_kind: kind,
        a4a_code: code,
        a4a_reference: reference,
        a4a_attempts: 1,
        a4a_next_attempt_at: null,
        report_json: { placement, report } as never,
        fulfilment_status: "awaiting_review",
        fulfilment_message: "Report received from API4ALL — awaiting admin review before release.",
        delivered_at: null,
      })
      .eq("id", item.id);
    return { ok: true as const, code };
  } catch (reportError) {
    // The order is placed; the report just isn't ready yet — the scheduled poller
    // (or an API4ALL push to /api/public/a4a-callback) completes it automatically.
    await supabase
      .from("order_items")
      .update({
        a4a_kind: kind,
        a4a_code: code,
        a4a_reference: reference,
        a4a_attempts: 1,
        a4a_next_attempt_at: new Date(Date.now() + 5 * 60_000).toISOString(),
        report_json: { placement } as never,
        fulfilment_status: "processing",
        fulfilment_message: `Order placed with API4ALL (${reference}); awaiting report — retrying automatically. ${
          reportError instanceof Error ? reportError.message : "fetch failed"
        }`.slice(0, 900),
      })
      .eq("id", item.id);
    return { ok: true as const, code, pending: true as const };
  }

}

/* ------------------------------------------------------------------ */
/* Payments (Revolut Merchant)                                         */
/* ------------------------------------------------------------------ */

/** Create (or reuse) a Revolut checkout for an order and return the hosted checkout URL. */
const TRUSTED_ORIGIN_HOSTS = /^(?:(?:www\.)?companieshousecyprus\.com|[a-z0-9-]+\.lovable\.app|localhost(?::\d+)?)$/i;
function trustedReturnOrigin(origin: string): string {
  try {
    const url = new URL(origin);
    const okProtocol = url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost");
    if (okProtocol && TRUSTED_ORIGIN_HOSTS.test(url.host)) return url.origin;
  } catch {
    /* fall through */
  }
  return "https://companieshousecyprus.com";
}

/** Detect the real file type from its leading bytes; only document/image formats are accepted. */
export const DOCUMENT_EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "application/zip": "zip",
};

/**
 * Identifies an uploaded order document from its bytes, never the client-declared type.
 * ZIP bundles are accepted only when the file is named .zip, because Office files
 * (.docx/.xlsx) share the ZIP signature and remain unsupported.
 */
export function detectDocumentType(bytes: Uint8Array, fileName = ""): string | null {
  const starts = (sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x50, 0x4b, 0x03, 0x04]) && /\.zip$/i.test(fileName.trim())) return "application/zip";
  return null;
}

export async function startPayment(reference: string, token: string, origin: string) {
  const supabase = ordersClient();
  const { data: order, error } = await supabase
    .from("orders")
    .select("id, reference, status, email, full_name, total_cents, payment_order_id, checkout_url, payment_state")
    .eq("reference", reference.trim().toUpperCase())
    .eq("access_token", token.trim())
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!order) throw new Error("Order not found");
  if (order.status === "paid" || order.payment_state === "completed") {
    return { alreadyPaid: true as const, checkoutUrl: null };
  }
  if (order.checkout_url && order.payment_state === "pending") {
    return { alreadyPaid: false as const, checkoutUrl: order.checkout_url };
  }

  const { createRevolutOrder } = await import("@/lib/revolut.server");
  const safeOrigin = trustedReturnOrigin(origin);
  const redirectUrl = `${safeOrigin}/order/${order.reference}?token=${encodeURIComponent(token.trim())}`;

  const payment = await createRevolutOrder({
    amountCents: order.total_cents,
    reference: order.reference,
    description: `Companies House Cyprus order ${order.reference}`,
    email: order.email,
    fullName: order.full_name,
    redirectUrl,
  });

  await supabase
    .from("orders")
    .update({
      payment_provider: "revolut",
      payment_order_id: payment.id,
      payment_state: payment.state ?? "pending",
      checkout_url: payment.checkout_url ?? null,
    })
    .eq("id", order.id);

  if (!payment.checkout_url) throw new Error("Revolut did not return a checkout link");
  return { alreadyPaid: false as const, checkoutUrl: payment.checkout_url };
}

const PAID_STATES = new Set(["completed", "authorised", "authorized"]);


/**
 * Store the amounts Stripe actually charged (net, tax, total) so every screen
 * and email shows the exact figure that left the customer's card, even when
 * Stripe's tax engine applies a different rate than our own VAT estimate.
 */
export async function recordChargedTotals(
  orderId: string,
  amounts: {
    subtotalCents?: number | null;
    taxCents?: number | null;
    totalCents?: number | null;
    currency?: string | null;
  },
) {
  const supabase = ordersClient();
  const patch: {
    charged_subtotal_cents?: number;
    charged_tax_cents?: number;
    charged_total_cents?: number;
    charged_currency?: string;
  } = {};
  if (typeof amounts.subtotalCents === "number") patch.charged_subtotal_cents = amounts.subtotalCents;
  if (typeof amounts.taxCents === "number") patch.charged_tax_cents = amounts.taxCents;
  if (typeof amounts.totalCents === "number") patch.charged_total_cents = amounts.totalCents;
  if (amounts.currency) patch.charged_currency = amounts.currency.toLowerCase();
  if (Object.keys(patch).length === 0) return { ok: false as const };
  await supabase.from("orders").update(patch).eq("id", orderId);

  return { ok: true as const };
}

/** Same as recordChargedTotals but keyed by the human order reference (webhook path). */
export async function recordChargedTotalsByReference(
  reference: string,
  amounts: Parameters<typeof recordChargedTotals>[1],
) {
  const supabase = ordersClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id")
    .eq("reference", reference.trim().toUpperCase())
    .maybeSingle();
  if (!order) return { ok: false as const };
  return recordChargedTotals(order.id, amounts);
}

/** Mark an order paid and auto-fulfil every API4ALL item on it. */
export async function markOrderPaid(orderId: string) {
  const supabase = ordersClient();
  const { data: order } = await supabase
    .from("orders")
    .select(
      "id, status, reference, access_token, full_name, email, firm, vat_number, subtotal_cents, service_fee_cents, apostille_fee_cents, vat_cents, total_cents, charged_subtotal_cents, charged_tax_cents, charged_total_cents, charged_currency, paid_at",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (!order) return { ok: false as const };
  if (order.status !== "paid" && order.status !== "delivered") {
    const paidAt = new Date().toISOString();
    await supabase
      .from("orders")
      .update({ status: "paid", payment_state: "completed", paid_at: paidAt })
      .eq("id", orderId);

    const { data: emailItems } = await supabase
      .from("order_items")
      .select("product_name, company_name, company_number, quantity, total_cents")
      .eq("order_id", orderId);

    const { sendOrderConfirmationEmail, sendPaymentReceiptEmail } = await import(
      "@/lib/order-emails.server"
    );
    await sendOrderConfirmationEmail(order, emailItems ?? []);
    await sendPaymentReceiptEmail({ ...order, paid_at: paidAt });
  }

  const { data: items } = await supabase
    .from("order_items")
    .select("id, a4a_kind, product_slug, fulfilment_status")
    .eq("order_id", orderId);

  for (const item of items ?? []) {
    // Already fetched, held for review, or placed and polling — a repeat
    // payment confirmation must never place a second paid supplier order.
    if (["delivered", "awaiting_review", "processing"].includes(item.fulfilment_status ?? "")) continue;
    if (item.product_slug === SANCTIONS_SNAPSHOT_SLUG) {
      try {
        await fulfilSanctionsSnapshotItem(item.id);
      } catch {
        /* screening failures are recorded on the item itself */
      }
      continue;
    }
    const kind = item.a4a_kind ?? A4A_PRODUCT_KIND[item.product_slug];
    if (!kind) continue;
    try {
      await fulfilOrderItem(item.id);
    } catch {
      /* fulfilment failures are recorded on the item itself */
    }
  }

  if ((items ?? []).some((item) => item.product_slug === "company-monitoring")) {
    try {
      const { createEntitlementsForOrder } = await import("@/lib/monitoring.server");
      await createEntitlementsForOrder(orderId);
    } catch (err) {
      console.error("Monitoring entitlement creation failed", orderId, err);
    }
  }
  if ((items ?? []).some((item) => item.product_slug === "monitoring-renewal")) {
    try {
      const { renewEntitlementsForOrder } = await import("@/lib/monitoring.server");
      await renewEntitlementsForOrder(orderId);
    } catch (err) {
      console.error("Monitoring renewal failed", orderId, err);
    }
  }

  // Monitoring plans are live the moment they're paid for, so a basket whose
  // items all fulfilled instantly should show as delivered straight away.
  await markOrderDeliveredIfComplete(orderId);
  return { ok: true as const };
}

/**
 * Mark the order delivered once every item on it has been fulfilled. Monitoring
 * items fulfil instantly at payment time, so monitoring-only baskets become
 * delivered immediately; mixed baskets wait for the slower fulfilment flows.
 */
async function markOrderDeliveredIfComplete(orderId: string) {
  const supabase = ordersClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id, status, reference, access_token, full_name, email, delivered_at")
    .eq("id", orderId)
    .maybeSingle();
  if (!order || order.status === "delivered") return;

  const { data: items } = await supabase
    .from("order_items")
    .select("id, fulfilment_status")
    .eq("order_id", orderId);
  if (!items?.length) return;
  if (!items.every((item) => item.fulfilment_status === "delivered")) return;

  const deliveredAt = order.delivered_at ?? new Date().toISOString();
  await supabase
    .from("orders")
    .update({ status: "delivered", delivered_at: deliveredAt })
    .eq("id", orderId);

  await notifyOrderDelivered(order.id, {
    reference: order.reference,
    access_token: order.access_token,
    full_name: order.full_name,
    email: order.email,
  });
}

/** Look up the payment status at Revolut and reconcile the order (used on return from checkout). */
export async function syncPayment(reference: string, token: string) {
  const supabase = ordersClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id, status, payment_order_id")
    .eq("reference", reference.trim().toUpperCase())
    .eq("access_token", token.trim())
    .maybeSingle();
  if (!order?.payment_order_id) return { status: order?.status ?? null, paid: false };
  if (order.status === "paid" || order.status === "delivered") return { status: order.status, paid: true };

  const { retrieveRevolutOrder } = await import("@/lib/revolut.server");
  const payment = await retrieveRevolutOrder(order.payment_order_id);
  const paid = PAID_STATES.has((payment.state ?? "").toLowerCase());
  if (paid) {
    await markOrderPaid(order.id);
    return { status: "paid", paid: true };
  }
  await supabase.from("orders").update({ payment_state: payment.state ?? null }).eq("id", order.id);
  return { status: order.status, paid: false };
}

/** Webhook path: reconcile by the Revolut order id. */
export async function markPaidByPaymentId(paymentOrderId: string) {
  const supabase = ordersClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id")
    .eq("payment_order_id", paymentOrderId)
    .maybeSingle();
  if (!order) return { ok: false as const };
  return markOrderPaid(order.id);
}

/** Webhook path: record a failed/cancelled payment. */
export async function markPaymentState(paymentOrderId: string, state: string) {
  const supabase = ordersClient();
  await supabase.from("orders").update({ payment_state: state }).eq("payment_order_id", paymentOrderId);
  return { ok: true as const };
}

/** Orders linked to a signed-in user account or email address — powers the client portal. */
export async function listOrdersForUser(userId: string, email: string, limit = 100) {
  const supabase = ordersClient();
  const cols = `${ORDER_COLUMNS}, access_token, paid_at, order_items(${ITEM_COLUMNS})`;
  const normalized = email.trim().toLowerCase();
  const byUser = supabase.from("orders").select(cols).eq("user_id", userId)
    .order("created_at", { ascending: false }).limit(limit);
  // Keep the wildcard guard: ILIKE must match the whole email, ignoring case only.
  const byEmail = normalized && /^[^\s@%_*,()\\]+@[^\s@%_*,()\\]+$/.test(normalized)
    ? supabase.from("orders").select(cols).ilike("email", normalized)
        .order("created_at", { ascending: false }).limit(limit)
    : null;
  const [a, b] = await Promise.all([byUser, byEmail ?? Promise.resolve({ data: [], error: null })]);
  if (a.error) throw new Error(a.error.message);
  if (b.error) throw new Error(b.error.message);
  const seen = new Map<string, any>();
  for (const row of [...(a.data ?? []), ...((b.data as any[]) ?? [])]) seen.set((row as any).id, row);
  return [...seen.values()]
    .sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)))
    .slice(0, limit) as typeof a.data extends (infer R)[] | null ? R[] : never;
}

/* ------------------------------------------------------------------ */
/* Monitoring dates + uploaded documents                               */
/* ------------------------------------------------------------------ */

const DOCUMENTS_BUCKET = "order-documents";

const nullableDate = (value?: string | null) => {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
};

/** Admin: set the promised due date (and optionally the delivery date) on an order. */
export async function setOrderDates(input: {
  reference: string;
  dueDate?: string | null;
  deliveredAt?: string | null;
}) {
  const supabase = ordersClient();
  const delivered = nullableDate(input.deliveredAt);
  const { error } = await supabase
    .from("orders")
    .update({
      due_date: nullableDate(input.dueDate),
      delivered_at: delivered ? new Date(`${delivered}T12:00:00Z`).toISOString() : null,
    })
    .eq("reference", input.reference.trim().toUpperCase());

  if (error) throw new Error(error.message);
  return { ok: true as const };
}

/** Admin: set a per-line due date. */
export async function setOrderItemDueDate(itemId: string, dueDate?: string | null) {
  const supabase = ordersClient();
  const { error } = await supabase
    .from("order_items")
    .update({ due_date: nullableDate(dueDate) })
    .eq("id", itemId);
  if (error) throw new Error(error.message);
  return { ok: true as const };
}

/** Admin: upload one or more completed documents for an order line and notify the client. */
export async function uploadOrderItemDocuments(input: {
  itemId: string;
  files: { fileName: string; contentType: string; base64: string }[];
  notify: boolean;
}) {
  const supabase = ordersClient();
  const { data: item, error } = await supabase
    .from("order_items")
    .select("id, order_id, product_name, company_name, company_number")
    .eq("id", input.itemId)
    .single();
  if (error || !item) throw new Error(error?.message ?? "Order item not found");
  if (!input.files.length) throw new Error("No files to upload");

  const uploaded: { path: string; name: string; size: number }[] = [];

  for (const file of input.files) {
    const binary = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0));
    if (binary.byteLength === 0) throw new Error(`${file.fileName || "File"} is empty`);
    if (binary.byteLength > 25 * 1024 * 1024) throw new Error("Files must be 25 MB or smaller");

    const detectedType = detectDocumentType(binary, file.fileName);
    if (!detectedType) throw new Error(`${file.fileName || "File"} must be a PDF, PNG, JPEG or ZIP file`);
    const ext = DOCUMENT_EXTENSIONS[detectedType]!;
    const baseName = file.fileName.replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9._-]+/g, "-").slice(-110) || "document";
    const safeName = `${baseName}.${ext}`;
    const path = `${item.order_id}/${item.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`;

    const { error: uploadError } = await supabase.storage
      .from(DOCUMENTS_BUCKET)
      .upload(path, binary, { contentType: detectedType, upsert: true });
    if (uploadError) throw new Error(uploadError.message);

    const { error: insertError } = await supabase.from("order_documents").insert({
      order_id: item.order_id,
      order_item_id: item.id,
      path,
      name: safeName,
      size_bytes: binary.byteLength,
      content_type: detectedType,
    });
    if (insertError) throw new Error(insertError.message);

    uploaded.push({ path, name: safeName, size: binary.byteLength });
  }

  const latest = uploaded[uploaded.length - 1]!;
  const deliveredAt = new Date().toISOString();
  const { error: updateError } = await supabase
    .from("order_items")
    .update({
      document_path: latest.path,
      document_name: latest.name,
      document_size: latest.size,
      fulfilment_status: "delivered",
      fulfilment_message: null,
      delivered_at: deliveredAt,
    })
    .eq("id", item.id);
  if (updateError) throw new Error(updateError.message);

  const { data: order } = await supabase
    .from("orders")
    .select("id, reference, full_name, email, status")
    .eq("id", item.order_id)
    .maybeSingle();

  // Mark the whole order delivered once every line is done.
  const { data: siblings } = await supabase
    .from("order_items")
    .select("fulfilment_status")
    .eq("order_id", item.order_id);
  const allDelivered = (siblings ?? []).every((row) => row.fulfilment_status === "delivered");
  if (order && allDelivered) {
    await supabase
      .from("orders")
      .update({ status: "delivered", delivered_at: deliveredAt })
      .eq("id", order.id);
  }

  if (order && input.notify) {
    const { sendDocumentReadyEmail } = await import("@/lib/order-emails.server");
    await sendDocumentReadyEmail(
      { reference: order.reference, full_name: order.full_name, email: order.email },
      {
        product_name: item.product_name,
        company_name: item.company_name,
        company_number: item.company_number,
        document_name: uploaded.map((doc) => doc.name).join(", "),
      },
    );
  }

  return { ok: true as const, documentNames: uploaded.map((doc) => doc.name), notified: input.notify };
}

/** Admin: remove one uploaded document. */
export async function deleteOrderDocument(documentId: string) {
  const supabase = ordersClient();
  const { data: doc } = await supabase
    .from("order_documents")
    .select("id, path, order_item_id")
    .eq("id", documentId)
    .maybeSingle();
  if (!doc) throw new Error("Document not found");

  await supabase.storage.from(DOCUMENTS_BUCKET).remove([doc.path]);
  const { error } = await supabase.from("order_documents").delete().eq("id", doc.id);
  if (error) throw new Error(error.message);

  // Keep the order line's "latest document" pointer in sync.
  const { data: remaining } = await supabase
    .from("order_documents")
    .select("path, name, size_bytes")
    .eq("order_item_id", doc.order_item_id)
    .order("created_at", { ascending: false })
    .limit(1);
  const latest = remaining?.[0];
  await supabase
    .from("order_items")
    .update({
      document_path: latest?.path ?? null,
      document_name: latest?.name ?? null,
      document_size: latest?.size_bytes ?? null,
    })
    .eq("id", doc.order_item_id);

  return { ok: true as const };
}

/** Time-limited download link for an uploaded document. */
export async function signOrderDocument(path: string, expiresIn = 60) {
  const supabase = ordersClient();
  const { data, error } = await supabase.storage.from(DOCUMENTS_BUCKET).createSignedUrl(path, expiresIn);
  if (error || !data?.signedUrl) throw new Error(error?.message ?? "Could not create a download link");
  return data.signedUrl;
}

/** Resolve a download link for one item, checking the caller owns the order. */
export async function documentUrlForUser(itemId: string, userId: string, email: string, documentId?: string) {
  const supabase = ordersClient();
  const { data: item } = await supabase
    .from("order_items")
    .select("id, document_path, orders!inner(user_id, email)")
    .eq("id", itemId)
    .maybeSingle();
  const owner = (item as { orders?: { user_id: string | null; email: string | null } } | null)?.orders;
  if (!item || !owner) throw new Error("Document not found");
  const mine =
    (owner.user_id && owner.user_id === userId) ||
    (owner.email ?? "").toLowerCase() === email.trim().toLowerCase();
  if (!mine) throw new Error("Document not found");
  const path = documentId ? await documentPath(documentId, itemId) : item.document_path;
  if (!path) throw new Error("Document not found");
  return signOrderDocument(path);
}

/** Look up one stored document, scoped to its order line. */
async function documentPath(documentId: string, itemId: string) {
  const supabase = ordersClient();
  const { data } = await supabase
    .from("order_documents")
    .select("path")
    .eq("id", documentId)
    .eq("order_item_id", itemId)
    .maybeSingle();
  return data?.path ?? null;
}

/** Resolve a download link for one item using the order reference + access token. */
export async function documentUrlForToken(itemId: string, reference: string, token: string, documentId?: string) {
  const supabase = ordersClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id")
    .eq("reference", reference.trim().toUpperCase())
    .eq("access_token", token.trim())
    .maybeSingle();
  if (!order) throw new Error("Order not found");
  const { data: item } = await supabase
    .from("order_items")
    .select("document_path")
    .eq("id", itemId)
    .eq("order_id", order.id)
    .maybeSingle();
  if (!item) throw new Error("Document not found");
  const path = documentId ? await documentPath(documentId, itemId) : item.document_path;
  if (!path) throw new Error("Document not found");
  return signOrderDocument(path);
}

/** Slug of the apostille add-on used for follow-up billing. */
export const APOSTILLE_FOLLOW_UP_SLUG = "apostille-certification";

async function paymentRequestPayload(reference: string) {
  const supabase = ordersClient();
  const { data, error } = await supabase
    .from("orders")
    .select(
      "reference, access_token, email, full_name, notes, subtotal_cents, vat_cents, total_cents, status, order_items(product_name, quantity, company_name, company_number)",
    )
    .eq("reference", reference)
    .maybeSingle();
  if (error || !data) throw new Error(error?.message ?? "Order not found");
  const item = (data.order_items ?? [])[0];
  const sourceReference = /order (CHC-[A-Z0-9-]+)/i.exec(data.notes ?? "")?.[1] ?? null;
  return { order: data, item, sourceReference };
}

/**
 * Raises a separate, payable order for an apostille on an already-issued
 * certificate, and emails the client a payment link.
 */
export async function createApostilleFollowUpOrder(input: {
  sourceReference: string;
  quantity?: number;
  itemId?: string | null;
  notify?: boolean;
}) {
  const supabase = ordersClient();
  const { data: source, error } = await supabase
    .from("orders")
    .select(
      "id, reference, full_name, email, firm, vat_number, phone, user_id, order_items(id, product_name, company_slug, company_name, company_number)",
    )
    .eq("reference", input.sourceReference.trim())
    .maybeSingle();
  if (error || !source) throw new Error(error?.message ?? "Original order not found");

  const items = source.order_items ?? [];
  const item = (input.itemId ? items.find((row) => row.id === input.itemId) : items[0]) ?? items[0];
  const quantity = Math.min(20, Math.max(1, Math.round(input.quantity || 1)));

  const created = await placeOrder({
    fullName: source.full_name,
    email: source.email,
    firm: source.firm,
    vatNumber: source.vat_number,
    phone: source.phone,
    userId: source.user_id,
    notes: `Apostille requested for order ${source.reference}${item?.product_name ? ` — ${item.product_name}` : ""}.`,
    items: [
      {
        productSlug: APOSTILLE_FOLLOW_UP_SLUG,
        companySlug: item?.company_slug ?? null,
        companyName: item?.company_name ?? null,
        companyNumber: item?.company_number ?? null,
        quantity,
      },
    ],
  });

  let emailed = false;
  if (input.notify !== false) {
    emailed = await sendApostillePaymentRequest(created.reference);
  }

  return { ...created, emailed };
}

/**
 * (Re)sends the payment-request email for a follow-up order. Returns false when
 * the send fails or the recipient is suppressed. Resends use a fresh
 * idempotency suffix so they are not deduped against the original send.
 */
export async function sendApostillePaymentRequest(
  reference: string,
  options: { resend?: boolean } = {},
) {
  const { order, item, sourceReference } = await paymentRequestPayload(reference);
  if (!order.email || !order.access_token) return false;
  try {
    const { sendPaymentRequestEmail } = await import("@/lib/order-emails.server");
    const result = await sendPaymentRequestEmail({
      idempotencySuffix: options.resend ? `resend-${Date.now()}` : null,
      reference: order.reference,
      accessToken: order.access_token,
      email: order.email,
      fullName: order.full_name,
      sourceReference,
      description: `${item?.product_name ?? "Apostille certification"}${
        (item?.quantity ?? 1) > 1 ? ` × ${item?.quantity}` : ""
      }`,
      company: [item?.company_name, item?.company_number].filter(Boolean).join(" · ") || null,
      subtotalCents: order.subtotal_cents ?? 0,
      vatCents: order.vat_cents ?? 0,
      totalCents: order.total_cents ?? 0,
    });
    return result.sent;
  } catch (sendError) {
    console.error("Payment request email failed", reference, sendError);
    return false;
  }
}

/** Slug for admin-raised custom charges (courier, extra fees). Priced inline, no catalog price. */
export const CUSTOM_CHARGE_SLUG = "custom-charge";

/** Slug for admin-issued Structure Report Enhanced orders with an open, admin-set price. */
export const STRUCTURE_REPORT_ENHANCED_SLUG = "structure-report-enhanced";
export const STRUCTURE_REPORT_ENHANCED_NAME = "Structure Report Enhanced";

export type StandalonePaymentLinkInput = {
  fullName: string;
  email: string;
  firm?: string | null;
  companyName?: string | null;
  companyNumber?: string | null;
  netCents: number;
  applyVat: boolean;
  notify?: boolean;
};

/** True when the address already belongs to a customer with an earlier order. */
export async function isExistingCustomerEmail(email: string): Promise<boolean> {
  const value = email.trim().toLowerCase();
  if (!value) return false;
  const { escapeLikePattern } = await import("@/lib/like-pattern");
  const { data, error } = await ordersClient()
    .from("orders")
    .select("id")
    .ilike("email", escapeLikePattern(value))
    .limit(1);
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/** Validates and normalises input for a standalone open-price payment link order. */
export function validateStandalonePaymentLinkInput(input: StandalonePaymentLinkInput) {
  const fullName = input.fullName.trim().slice(0, 160);
  if (!fullName) throw new Error("Client name is required");
  const email = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("A valid client email is required");
  if (!Number.isFinite(input.netCents) || input.netCents <= 0 || input.netCents > 10_000_000) {
    throw new Error("Enter a valid price between €0.50 and €100,000");
  }
  const totals = customChargeTotals(input.netCents, Boolean(input.applyVat));
  if (totals.total < 50) throw new Error("Amount must be at least €0.50");
  const firm = input.firm?.trim().slice(0, 160) || null;
  const companyName = input.companyName?.trim().slice(0, 200) || null;
  const companyNumber = input.companyNumber?.trim().toUpperCase().slice(0, 40) || null;
  return { fullName, email, firm, companyName, companyNumber, ...totals };
}

/** VAT on a custom charge: 19% of net when enabled, rounded to the cent. */
export function customChargeTotals(netCents: number, applyVat: boolean) {
  const net = Math.max(0, Math.round(netCents));
  const vat = applyVat ? Math.round(net * 0.19) : 0;
  return { net, vat, total: net + vat };
}

/** Raises a payable order with a free-text description and amount for an existing customer order. */
export async function createCustomChargeOrder(input: {
  sourceReference: string;
  description: string;
  netCents: number;
  applyVat: boolean;
  notify?: boolean;
}) {
  const supabase = ordersClient();
  const description = input.description.trim().slice(0, 200);
  if (!description) throw new Error("Add a description");
  const { net, vat, total } = customChargeTotals(input.netCents, input.applyVat);
  if (total < 50) throw new Error("Amount must be at least €0.50");

  const { data: source, error } = await supabase
    .from("orders")
    .select("reference, full_name, email, firm, vat_number, phone, user_id, order_items(company_slug, company_name, company_number)")
    .eq("reference", input.sourceReference.trim().toUpperCase())
    .maybeSingle();
  if (error || !source) throw new Error(error?.message ?? "Original order not found");
  const item = (source.order_items ?? [])[0];

  const reference = makeReference();
  const accessToken = randomToken();
  const { data: order, error: insertError } = await supabase
    .from("orders")
    .insert({
      reference,
      access_token: accessToken,
      user_id: source.user_id,
      full_name: source.full_name,
      email: source.email,
      firm: source.firm,
      vat_number: source.vat_number,
      phone: source.phone,
      notes: `${description} — follow-up charge for order ${source.reference}.`,
      subtotal_cents: net,
      service_fee_cents: 0,
      apostille_fee_cents: 0,
      vat_cents: vat,
      total_cents: total,
      status: "awaiting_payment",
    })
    .select("id, reference, access_token")
    .single();
  if (insertError || !order) throw new Error(insertError?.message ?? "Could not create the order");

  const { error: itemError } = await supabase.from("order_items").insert({
    order_id: order.id,
    product_slug: CUSTOM_CHARGE_SLUG,
    product_name: description,
    company_slug: item?.company_slug ?? null,
    company_name: item?.company_name ?? null,
    company_number: item?.company_number ?? null,
    quantity: 1,
    document_price_cents: net,
    service_fee_cents: 0,
    apostille: false,
    apostille_fee_cents: 0,
    vat_cents: vat,
    total_cents: total,
    a4a_kind: null,
    fulfilment_status: "pending",
  });
  if (itemError) throw new Error(itemError.message);

  const emailed = input.notify === false ? false : await sendApostillePaymentRequest(order.reference);
  return { reference: order.reference, token: order.access_token, emailed, total };
}

/** Raises a standalone payable order for a Structure Report Enhanced with an open admin-set price. */
export async function createStructureReportEnhancedOrder(input: StandalonePaymentLinkInput) {
  const supabase = ordersClient();
  const { fullName, email, firm, companyName, companyNumber, net, vat, total } =
    validateStandalonePaymentLinkInput(input);

  const reference = makeReference();
  const accessToken = randomToken();
  const { data: order, error: insertError } = await supabase
    .from("orders")
    .insert({
      reference,
      access_token: accessToken,
      user_id: null,
      full_name: fullName,
      email,
      firm,
      vat_number: null,
      phone: null,
      notes: `${STRUCTURE_REPORT_ENHANCED_NAME} — payment link issued from admin.`,
      subtotal_cents: net,
      service_fee_cents: 0,
      apostille_fee_cents: 0,
      vat_cents: vat,
      total_cents: total,
      status: "awaiting_payment",
    })
    .select("id, reference, access_token")
    .single();
  if (insertError || !order) throw new Error(insertError?.message ?? "Could not create the order");

  const { error: itemError } = await supabase.from("order_items").insert({
    order_id: order.id,
    product_slug: STRUCTURE_REPORT_ENHANCED_SLUG,
    product_name: STRUCTURE_REPORT_ENHANCED_NAME,
    company_slug: null,
    company_name: companyName,
    company_number: companyNumber,
    quantity: 1,
    document_price_cents: net,
    service_fee_cents: 0,
    apostille: false,
    apostille_fee_cents: 0,
    vat_cents: vat,
    total_cents: total,
    a4a_kind: null,
    fulfilment_status: "pending",
  });
  if (itemError) throw new Error(itemError.message);

  const emailed = input.notify === false ? false : await sendApostillePaymentRequest(order.reference);
  return { reference: order.reference, token: order.access_token, emailed, total };
}

import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileSearch, Loader2, RefreshCw, Send, Stamp, Upload } from "lucide-react";
import {
  adminDocumentUrl,
  adminFulfilItem,
  adminListOrders,
  adminSetItemDueDate,
  adminSetOrderDates,
  adminSetOrderStatus,
  adminDeleteItemDocument,
  adminUploadItemDocument,
  adminCreateApostilleOrder,
  adminResendPaymentRequest,
  adminResendDocuments,
  adminCreateCustomCharge,
  adminCreateStructureReportEnhancedLink,
} from "@/lib/orders.functions";
import { formatPrice } from "@/lib/products";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/admin/status-badge";


const VIEWS = ["all", "new", "processing", "review", "overdue", "due_today", "delivered", "open"] as const;
type OrderView = (typeof VIEWS)[number];

const VIEW_LABEL: Record<OrderView, string> = {
  all: "All",
  new: "New requests",
  processing: "In progress",
  review: "Awaiting review",
  overdue: "Overdue",
  due_today: "Due today",
  delivered: "Delivered",
  open: "Open",
};

export const Route = createFileRoute("/_authenticated/admin/orders")({
  validateSearch: (search: Record<string, unknown>): { view?: OrderView | undefined; ref?: string | undefined } => {
    const rawView = search["view"];
    const rawRef = search["ref"];
    return {
      view: VIEWS.includes(rawView as OrderView) ? (rawView as OrderView) : undefined,
      ref: typeof rawRef === "string" && rawRef ? rawRef : undefined,
    };
  },


  head: () => ({
    meta: [
      { title: "Orders — Admin" },
      { name: "description", content: "Review and fulfil customer certificate and report orders." },
      { property: "og:title", content: "Orders — Admin" },
      { property: "og:description", content: "Review and fulfil customer certificate and report orders." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AdminOrdersPage,
});

const euros = (cents: number) => formatPrice(cents / 100);
const STATUSES = ["awaiting_payment", "paid", "processing", "delivered", "cancelled"];

const dateInput = (value?: string | null) => (value ? value.slice(0, 10) : "");
const showDate = (value?: string | null) =>
  value ? new Date(value).toLocaleDateString("en-GB", { timeZone: "Asia/Nicosia" }) : "—";

const todayISO = () => new Date().toISOString().slice(0, 10);


function fileToBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });
}

function AdminOrdersPage() {
  const { view = "all", ref: refFilter } = Route.useSearch();
  const list = useServerFn(adminListOrders);

  const setStatus = useServerFn(adminSetOrderStatus);
  const fulfil = useServerFn(adminFulfilItem);
  const setOrderDates = useServerFn(adminSetOrderDates);
  const setItemDue = useServerFn(adminSetItemDueDate);
  const uploadDocument = useServerFn(adminUploadItemDocument);
  const documentUrl = useServerFn(adminDocumentUrl);
  const deleteDocument = useServerFn(adminDeleteItemDocument);
  const createApostille = useServerFn(adminCreateApostilleOrder);
  const resendPaymentRequest = useServerFn(adminResendPaymentRequest);
  const resendDocuments = useServerFn(adminResendDocuments);
  const createCustomCharge = useServerFn(adminCreateCustomCharge);
  const createEnhancedLink = useServerFn(adminCreateStructureReportEnhancedLink);
  const [chargeFor, setChargeFor] = useState<string | null>(null);
  const [chargeDesc, setChargeDesc] = useState("Courier delivery of physical documents");
  const [chargeAmount, setChargeAmount] = useState("");
  const [chargeVat, setChargeVat] = useState(true);
  const [chargeLink, setChargeLink] = useState<string | null>(null);
  const [showEnhancedForm, setShowEnhancedForm] = useState(false);
  const [enhancedName, setEnhancedName] = useState("");
  const [enhancedEmail, setEnhancedEmail] = useState("");
  const [enhancedFirm, setEnhancedFirm] = useState("");
  const [enhancedCompanyName, setEnhancedCompanyName] = useState("");
  const [enhancedCompanyNumber, setEnhancedCompanyNumber] = useState("");
  const [enhancedAmount, setEnhancedAmount] = useState("");
  const [enhancedVat, setEnhancedVat] = useState(true);
  const [enhancedLink, setEnhancedLink] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [notify, setNotify] = useState(true);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const fileInputs = useRef<Record<string, HTMLInputElement | null>>({});

  const query = useQuery({ queryKey: ["admin", "orders"], queryFn: () => list() });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["admin", "orders"] });

  const statusMutation = useMutation({
    mutationFn: (input: { reference: string; status: string }) => setStatus({ data: input }),
    onSuccess: invalidate,
  });

  const datesMutation = useMutation({
    mutationFn: (input: { reference: string; dueDate?: string | null; deliveredAt?: string | null }) =>
      setOrderDates({ data: input }),
    onSuccess: () => {
      setMessage("Order dates saved.");
      void invalidate();
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "Could not save dates"),
  });

  const itemDueMutation = useMutation({
    mutationFn: (input: { itemId: string; dueDate?: string | null }) => setItemDue({ data: input }),
    onSuccess: invalidate,
  });

  const uploadMutation = useMutation({
    mutationFn: async (input: { itemId: string; files: File[] }) => {
      const files = await Promise.all(
        input.files.map(async (file) => ({
          fileName: file.name,
          contentType: file.type || "application/octet-stream",
          base64: await fileToBase64(file),
        })),
      );
      return uploadDocument({ data: { itemId: input.itemId, files, notify } });
    },
    onSuccess: (result) => {
      const names = result.documentNames.join(", ");
      setMessage(
        result.notified ? `Uploaded ${names} — the client has been emailed.` : `Uploaded ${names}.`,
      );
      void invalidate();
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "Upload failed"),
    onSettled: () => setUploadingId(null),
  });

  const removeMutation = useMutation({
    mutationFn: (documentId: string) => deleteDocument({ data: { documentId } }),
    onSuccess: () => {
      setMessage("Document removed.");
      void invalidate();
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "Could not remove the document"),
  });

  const openDocument = async (path: string) => {
    try {
      const { url } = await documentUrl({ data: { path } });
      window.open(url, "_blank", "noopener");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not open the document");
    }
  };

  const fulfilMutation = useMutation({
    mutationFn: (itemId: string) => fulfil({ data: { itemId } }),
    onSuccess: (result) => {
      setMessage(result.ok ? "Report retrieved from API4ALL." : `Failed: ${result.message}`);
      void invalidate();
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "Fulfilment failed"),
  });

  const apostilleMutation = useMutation({
    mutationFn: (input: { reference: string; itemId: string; quantity: number }) =>
      createApostille({ data: input }),
    onSuccess: (result) => {
      setMessage(
        result.emailed
          ? `Apostille order ${result.reference} created — payment link emailed to the client.`
          : `Apostille order ${result.reference} created, but the email could not be sent. Resend it from the new order.`,
      );
      void invalidate();
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "Could not create the apostille order"),
  });

  const customChargeMutation = useMutation({
    mutationFn: (input: { reference: string; description: string; netCents: number; applyVat: boolean }) =>
      createCustomCharge({ data: input }),
    onSuccess: (result) => {
      setChargeLink(`${window.location.origin}/order/${result.reference}?token=${result.token}`);
      setMessage(
        result.emailed
          ? `Payment link ${result.reference} (${formatPrice(result.total / 100)}) created and emailed to the client.`
          : `Payment link ${result.reference} created, but the email could not be sent. Copy the link below or resend.`,
      );
      void invalidate();
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "Could not create the payment link"),
  });

  const enhancedLinkMutation = useMutation({
    mutationFn: (input: {
      fullName: string;
      email: string;
      firm: string | null;
      companyName: string | null;
      companyNumber: string | null;
      netCents: number;
      applyVat: boolean;
    }) => createEnhancedLink({ data: input }),
    onSuccess: (result) => {
      setEnhancedLink(`${window.location.origin}/order/${result.reference}?token=${result.token}`);
      setMessage(
        result.emailed
          ? `Structure Report Enhanced link ${result.reference} (${formatPrice(result.total / 100)}) created and emailed to the client.`
          : `Structure Report Enhanced link ${result.reference} created, but the email could not be sent. Copy the link below or resend.`,
      );
      void invalidate();
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "Could not create the payment link"),
  });

  const paymentRequestMutation = useMutation({
    mutationFn: (reference: string) => resendPaymentRequest({ data: { reference } }),
    onSuccess: (result) =>
      setMessage(result.emailed ? "Payment request resent." : "The payment request email could not be sent."),
    onError: (error) => setMessage(error instanceof Error ? error.message : "Could not resend the payment request"),
  });

  const resendDocsMutation = useMutation({
    mutationFn: (input: { reference: string; note: string | null }) => resendDocuments({ data: input }),
    onSuccess: (result) =>
      setMessage(
        result.unavailable > 0
          ? `Emailed ${result.to}, but ${result.unavailable} of ${result.documents} download link(s) could not be generated — check the files and resend.`
          : `Documents emailed to ${result.to} with 7-day download links.`,
      ),
    onError: (error) => setMessage(error instanceof Error ? error.message : "Could not resend the documents"),
  });

  const today = todayISO();
  const allOrders = query.data?.orders ?? [];
  const visibleOrders = allOrders.filter((order) => {
    if (refFilter && order.reference !== refFilter) return false;
    const open = order.status !== "delivered" && order.status !== "cancelled";
    switch (view) {
      case "new":
        return order.status === "paid" || order.status === "awaiting_payment";
      case "processing":
        return order.status === "processing";
      case "review":
        return (order.order_items ?? []).some((item) => item.fulfilment_status === "awaiting_review");
      case "overdue":
        return open && Boolean(order.due_date) && String(order.due_date) < today;
      case "due_today":
        return open && dateInput(order.due_date) === today;
      case "delivered":
        return order.status === "delivered";
      case "open":
        return open;
      default:
        return true;
    }
  });



  return (
    <div className="mx-auto max-w-6xl px-4 py-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Orders</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Confirm payment and pull Structure / Credit reports from API4ALL.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={showEnhancedForm ? "secondary" : "default"}
            onClick={() => {
              setShowEnhancedForm((open) => !open);
              setEnhancedLink(null);
            }}
          >
            <Send className="size-4" />
            Structure Report Enhanced link
          </Button>
          <label className="flex items-center gap-2 rounded-md border px-3 py-2 text-xs">
            <input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} />
            Email the client on upload
          </label>
          <Button asChild variant="outline">
            <Link to="/admin/users">Users</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/admin/usage">Usage</Link>
          </Button>
          <Button variant="outline" onClick={() => void invalidate()}>
            <RefreshCw className="size-4" /> Refresh
          </Button>
        </div>

      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {VIEWS.map((option) => (
          <Link
            key={option}
            to="/admin/orders"
            search={option === "all" ? {} : { view: option }}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              view === option ? "border-copper bg-copper/10 text-copper" : "hover:bg-muted/60"
            }`}
          >
            {VIEW_LABEL[option]}
          </Link>
        ))}
        {refFilter && (
          <Link
            to="/admin/orders"
            search={{}}
            className="rounded-full border border-copper bg-copper/10 px-3 py-1 text-xs font-medium text-copper"
          >
            {refFilter} ✕
          </Link>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">Status key:</span>
        {STATUSES.map((status) => (
          <span key={status} className="flex items-center gap-1.5">
            <StatusBadge status={status} />
            <span className="capitalize">{status.replace(/_/g, " ")}</span>
          </span>
        ))}
      </div>

      {message && <p className="mt-4 rounded-md border bg-card p-3 text-sm">{message}</p>}


      {showEnhancedForm && (() => {
        const parsedAmount = Number(enhancedAmount.replace(",", "."));
        const net = Number.isFinite(parsedAmount) && parsedAmount > 0 ? Math.round(parsedAmount * 100) : 0;
        const vat = enhancedVat ? Math.round(net * 0.19) : 0;
        const total = net + vat;
        const validEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(enhancedEmail.trim());
        const canSubmit = !enhancedLinkMutation.isPending && Boolean(enhancedName.trim()) && validEmail && total >= 50;
        return (
          <div className="mt-5 space-y-3 rounded-xl border bg-card p-5 text-sm shadow-panel">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold">Issue Structure Report Enhanced payment link</h2>
                <p className="text-xs text-muted-foreground">
                  Creates an order from Companies House Cyprus and emails the payment link to the client (with a copy to the office).
                </p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setShowEnhancedForm(false)}>Close</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="text-muted-foreground">Client name *</span>
                <input value={enhancedName} onChange={(e) => setEnhancedName(e.target.value)} maxLength={160}
                  placeholder="Full name" className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2" />
              </label>
              <label className="block">
                <span className="text-muted-foreground">Client email *</span>
                <input type="email" value={enhancedEmail} onChange={(e) => setEnhancedEmail(e.target.value)} maxLength={160}
                  placeholder="client@company.com" className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2" />
              </label>
              <label className="block">
                <span className="text-muted-foreground">Client firm (optional)</span>
                <input value={enhancedFirm} onChange={(e) => setEnhancedFirm(e.target.value)} maxLength={160}
                  placeholder="Law firm / company" className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2" />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-muted-foreground">Target Cyprus company name (optional)</span>
                <input value={enhancedCompanyName} onChange={(e) => setEnhancedCompanyName(e.target.value)} maxLength={200}
                  placeholder="e.g. ACME HOLDINGS LIMITED" className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2" />
              </label>
              <label className="block">
                <span className="text-muted-foreground">Company number (optional)</span>
                <input value={enhancedCompanyNumber} onChange={(e) => setEnhancedCompanyNumber(e.target.value)} maxLength={40}
                  placeholder="e.g. HE123456" className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2" />
              </label>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <label className="block">
                <span className="text-muted-foreground">Price excl. VAT (€) *</span>
                <input value={enhancedAmount} onChange={(e) => setEnhancedAmount(e.target.value)} inputMode="decimal"
                  placeholder="Enter price" className="mt-1 h-9 w-36 rounded-md border border-input bg-background px-2" />
              </label>
              <label className="flex h-9 items-center gap-2">
                <input type="checkbox" checked={enhancedVat} onChange={(e) => setEnhancedVat(e.target.checked)} />
                Add VAT 19%
              </label>
              <span className="h-9 leading-9 text-muted-foreground">
                Net {formatPrice(net / 100)} · VAT {formatPrice(vat / 100)} · <strong className="text-foreground">Total {formatPrice(total / 100)}</strong>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={!canSubmit}
                onClick={() => {
                  if (!window.confirm(`Create and email a Structure Report Enhanced link for ${formatPrice(total / 100)} to ${enhancedEmail.trim()}?`)) return;
                  enhancedLinkMutation.mutate({
                    fullName: enhancedName.trim(),
                    email: enhancedEmail.trim(),
                    firm: enhancedFirm.trim() || null,
                    companyName: enhancedCompanyName.trim() || null,
                    companyNumber: enhancedCompanyNumber.trim() || null,
                    netCents: net,
                    applyVat: enhancedVat,
                  });
                }}
              >
                {enhancedLinkMutation.isPending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                Create & email link
              </Button>
              {enhancedLink && (
                <Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(enhancedLink)}>
                  Copy link
                </Button>
              )}
            </div>
            {enhancedLink && <p className="break-all text-xs text-muted-foreground">{enhancedLink}</p>}
          </div>
        );
      })()}

      {query.isLoading && (
        <p className="mt-10 flex items-center gap-2 text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading orders…
        </p>
      )}

      <div className="mt-8 space-y-6">
        {visibleOrders.map((order) => (
          <div key={order.id} className="rounded-xl border bg-card p-5 shadow-panel">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-mono font-semibold">{order.reference}</p>
                <p className="text-sm text-muted-foreground">
                  {order.full_name} · {order.email}
                  {order.firm ? ` · ${order.firm}` : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                  {new Date(order.created_at).toLocaleString("en-GB")} · {euros(order.total_cents)} incl. VAT
                </p>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={order.status} />
                <select
                  value={order.status}
                  onChange={(event) =>
                    statusMutation.mutate({ reference: order.reference, status: event.target.value })
                  }
                  className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                >
                  {STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {status.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
                {(order.order_items ?? []).some((item) => item.product_slug !== "apostille-certification") && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={apostilleMutation.isPending}
                    onClick={() => {
                      const first = (order.order_items ?? [])[0];
                      if (!first) return;
                      const raw = window.prompt("How many certificates need an apostille?", "1");
                      if (raw === null) return;
                      const quantity = Math.max(1, Math.min(20, Number(raw) || 1));
                      apostilleMutation.mutate({ reference: order.reference, itemId: first.id, quantity });
                    }}
                  >
                    {apostilleMutation.isPending ? <Loader2 className="size-4 animate-spin" /> : <Stamp className="size-4" />}
                    Bill apostille
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setChargeFor(chargeFor === order.reference ? null : order.reference);
                    setChargeLink(null);
                  }}
                >
                  <Send className="size-4" />
                  Payment link
                </Button>
                {chargeFor === order.reference && (() => {
                  const net = Math.round((Number(chargeAmount.replace(",", ".")) || 0) * 100);
                  const vat = chargeVat ? Math.round(net * 0.19) : 0;
                  return (
                    <div className="w-full space-y-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
                      <label className="block">
                        <span className="text-muted-foreground">Description</span>
                        <input value={chargeDesc} onChange={(e) => setChargeDesc(e.target.value)} maxLength={200}
                          className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2" />
                      </label>
                      <div className="flex flex-wrap items-end gap-3">
                        <label className="block">
                          <span className="text-muted-foreground">Amount excl. VAT (€)</span>
                          <input value={chargeAmount} onChange={(e) => setChargeAmount(e.target.value)} inputMode="decimal" placeholder="0.00"
                            className="mt-1 h-9 w-32 rounded-md border border-input bg-background px-2" />
                        </label>
                        <label className="flex h-9 items-center gap-2">
                          <input type="checkbox" checked={chargeVat} onChange={(e) => setChargeVat(e.target.checked)} />
                          Add VAT 19%
                        </label>
                        <span className="h-9 leading-9 text-muted-foreground">
                          Net {formatPrice(net / 100)} · VAT {formatPrice(vat / 100)} · <strong className="text-foreground">Total {formatPrice((net + vat) / 100)}</strong>
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" disabled={customChargeMutation.isPending || net < 50 || !chargeDesc.trim()}
                          onClick={() => {
                            if (!window.confirm(`Create and email a payment link for ${formatPrice((net + vat) / 100)} to ${order.email}?`)) return;
                            customChargeMutation.mutate({ reference: order.reference, description: chargeDesc, netCents: net, applyVat: chargeVat });
                          }}>
                          {customChargeMutation.isPending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                          Create & email link
                        </Button>
                        {chargeLink && (
                          <Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(chargeLink)}>Copy link</Button>
                        )}
                      </div>
                      {chargeLink && <p className="break-all text-xs text-muted-foreground">{chargeLink}</p>}
                    </div>
                  );
                })()}
                {order.status === "awaiting_payment" &&
                  (order.order_items ?? []).some(
                    (item) =>
                      item.product_slug === "apostille-certification" ||
                      item.product_slug === "custom-charge" ||
                      item.product_slug === "structure-report-enhanced",
                  ) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={paymentRequestMutation.isPending}
                      onClick={() => paymentRequestMutation.mutate(order.reference)}
                    >
                      {paymentRequestMutation.isPending ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Send className="size-4" />
                      )}
                      Resend payment link
                    </Button>
                  )}
                {(order.order_items ?? []).some((item) => item.document_path) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={resendDocsMutation.isPending}
                    onClick={() => {
                      const note = window.prompt("Optional message to include in the email (leave empty for none):", "");
                      if (note === null) return;
                      resendDocsMutation.mutate({ reference: order.reference, note: note.trim() || null });
                    }}
                  >
                    {resendDocsMutation.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Send className="size-4" />
                    )}
                    Email documents
                  </Button>
                )}
              </div>
            </div>

            {order.notes && <p className="mt-3 rounded-md bg-muted/40 p-3 text-sm">{order.notes}</p>}

            <dl className="mt-4 grid gap-x-6 gap-y-2 border-y py-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">Documents</dt>
                <dd className="font-medium">{euros(order.subtotal_cents)}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">Service fee</dt>
                <dd className="font-medium">{euros(order.service_fee_cents)}</dd>
              </div>
              {(order.apostille_fee_cents ?? 0) > 0 && (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-muted-foreground">Apostille service</dt>
                  <dd className="font-medium">{euros(order.apostille_fee_cents)}</dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">VAT (19%)</dt>
                <dd className="font-medium">{euros(order.vat_cents)}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="font-semibold">Total</dt>
                <dd className="font-semibold">{euros(order.total_cents)}</dd>
              </div>
            </dl>

            <div className="mt-4 grid gap-3 rounded-lg border bg-muted/20 p-3 sm:grid-cols-3">
              <label className="block text-xs">
                <span className="block uppercase tracking-wide text-muted-foreground">Order date</span>
                <span className="mt-1 block text-sm font-medium">{showDate(order.created_at)}</span>
              </label>
              <label className="block text-xs">
                <span className="block uppercase tracking-wide text-muted-foreground">Due date</span>
                <input
                  type="date"
                  defaultValue={dateInput(order.due_date)}
                  onChange={(event) =>
                    datesMutation.mutate({
                      reference: order.reference,
                      dueDate: event.target.value || null,
                      deliveredAt: dateInput(order.delivered_at) || null,
                    })
                  }
                  className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                />
              </label>
              <label className="block text-xs">
                <span className="block uppercase tracking-wide text-muted-foreground">Delivery date</span>
                <input
                  type="date"
                  defaultValue={dateInput(order.delivered_at)}
                  onChange={(event) =>
                    datesMutation.mutate({
                      reference: order.reference,
                      dueDate: dateInput(order.due_date) || null,
                      deliveredAt: event.target.value || null,
                    })
                  }
                  className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                />
              </label>
            </div>

            <ul className="mt-4 space-y-2">
              {(order.order_items ?? []).map((item) => (
                <li key={item.id} className="rounded-lg border p-3 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-medium">
                        {item.product_name}
                        {item.quantity > 1 ? ` × ${item.quantity}` : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {item.company_name ?? "—"}
                        {item.company_number ? ` · ${item.company_number}` : ""} · {item.fulfilment_status}
                        {item.fulfilment_message ? ` · ${item.fulfilment_message}` : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Due {showDate(item.due_date)} · Delivered {showDate(item.delivered_at)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {item.product_slug === "sanctions-risk-snapshot" && (
                        <Button asChild size="sm" variant={item.fulfilment_status === "awaiting_review" ? "default" : "outline"}>
                          <Link to="/admin/screening-report/$itemId" params={{ itemId: item.id }}>
                            <FileSearch className="size-4" />{" "}
                            {item.fulfilment_status === "awaiting_review" ? "Review screening" : "View screening"}
                          </Link>
                        </Button>
                      )}
                      {item.a4a_kind && item.fulfilment_status === "awaiting_review" && (
                        <Button asChild size="sm">
                          <Link to="/admin/reports/$itemId" params={{ itemId: item.id }}>
                            <FileSearch className="size-4" /> Review report
                          </Link>
                        </Button>
                      )}
                      {item.a4a_kind && item.fulfilment_status === "delivered" && (
                        <Button asChild size="sm" variant="outline">
                          <Link to="/admin/reports/$itemId" params={{ itemId: item.id }}>
                            <FileSearch className="size-4" /> View report
                          </Link>
                        </Button>
                      )}
                      {item.a4a_kind &&
                        item.fulfilment_status !== "delivered" &&
                        item.fulfilment_status !== "awaiting_review" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={fulfilMutation.isPending}
                            onClick={() => fulfilMutation.mutate(item.id)}
                          >
                            {fulfilMutation.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
                            Fetch {item.a4a_kind} report
                          </Button>
                        )}
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <input
                      type="date"
                      defaultValue={dateInput(item.due_date)}
                      onChange={(event) =>
                        itemDueMutation.mutate({ itemId: item.id, dueDate: event.target.value || null })
                      }
                      className="h-9 rounded-md border border-input bg-background px-2 text-xs"
                      aria-label="Line due date"
                    />
                    <input
                      ref={(element) => {
                        fileInputs.current[item.id] = element;
                      }}
                      type="file"
                      multiple
                      accept=".pdf,.png,.jpg,.jpeg,.zip"
                      className="hidden"
                      onChange={(event) => {
                        const files = Array.from(event.target.files ?? []);
                        event.target.value = "";
                        if (files.length === 0) return;
                        setUploadingId(item.id);
                        uploadMutation.mutate({ itemId: item.id, files });
                      }}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={uploadingId === item.id}
                      onClick={() => fileInputs.current[item.id]?.click()}
                    >
                      {uploadingId === item.id ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Upload className="size-4" />
                      )}
                      {(item.order_documents?.length ?? 0) > 0 ? "Add documents" : "Upload documents"}
                    </Button>
                  </div>
                  {(item.order_documents?.length ?? 0) > 0 && (
                    <ul className="mt-3 space-y-1">
                      {[...(item.order_documents ?? [])]
                        .sort((a, b) => a.created_at.localeCompare(b.created_at))
                        .map((doc) => (
                          <li key={doc.id} className="flex flex-wrap items-center gap-2 text-xs">
                            <Button size="sm" variant="ghost" onClick={() => void openDocument(doc.path)}>
                              <Download className="size-4" /> {doc.name}
                            </Button>
                            <span className="text-muted-foreground">
                              {Math.max(1, Math.round(doc.size_bytes / 1024))} KB · {showDate(doc.created_at)}
                            </span>
                            <button
                              type="button"
                              className="text-muted-foreground underline hover:text-foreground"
                              onClick={() => removeMutation.mutate(doc.id)}
                            >
                              Remove
                            </button>
                          </li>
                        ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>

          </div>
        ))}
        {query.data && visibleOrders.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {allOrders.length === 0 ? "No orders yet." : "No orders match this filter."}
          </p>
        )}

      </div>
    </div>
  );
}

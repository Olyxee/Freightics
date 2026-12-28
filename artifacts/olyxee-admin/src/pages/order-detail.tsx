import { useEffect, useState } from "react";
import { LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { FaFilePdf } from "react-icons/fa6";
import { Link, useLocation, useParams, useSearch } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useOrder,
  useUpdateOrderStatus,
  useSendNotification,
  useNotificationLogs,
  useUpdateCustomer,
} from "@/hooks/use-supabase-queries";
import { useAuth } from "@/contexts/auth-context";
import { useTheme } from "@/contexts/theme-context";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusBadge } from "@/components/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  ArrowLeft, Boxes, Check, ChevronDown, CircleCheck,
  ArrowRight, ClipboardCheck, Clock, Container, Copy, CreditCard, Ellipsis, ExternalLink, FileText,
  History, LayoutDashboard, Lock, Mail, MapPin, Package, PackageX, Pencil,
  Plane, Plus, Receipt, Route, ScanBarcode, Send, ShieldCheck, Ship, Trash2,
  TriangleAlert, Truck, UserRound, Warehouse,
} from "lucide-react";
import { EmptyState } from "@/components/page-loader";
import { toast } from "sonner";
import { format, isValid } from "date-fns";
import { ApiError, apiFetch } from "@/lib/api";
import { normalizeLogisticsStatus } from "@workspace/order-statuses";
import {
  statusChoices,
  logisticsFlow,
  ORDER_STATUSES,
  isTerminal,
  getStatusVisual,
  isLogisticsTerminal,
  nextLogisticsStatus,
  remainingLogisticsStatuses,
  TRANSPORT_MODE_LABELS,
  SHIPMENT_EXCEPTION_TYPES,
  shipmentExceptionExplanation,
  shipmentExceptionLabel,
  type ShipmentExceptionType,
  type TransportMode,
} from "@/lib/order-statuses";

function displayDate(value: string | Date | null | undefined, pattern: string, fallback = "Date unavailable") {
  if (!value) return fallback;
  const date = value instanceof Date ? value : new Date(value);
  return isValid(date) ? format(date, pattern) : fallback;
}

// ─── Copy button ──────────────────────────────────────────────────────────────

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button
      type="button"
      onClick={copy}
      className="p-1.5 text-muted-foreground hover:text-foreground transition-colors border hover:bg-muted/50"
      title={copied ? "Copied" : "Copy to clipboard"}
      aria-label={copied ? "Copied to clipboard" : "Copy to clipboard"}
    >
      {copied
        ? <Check className="h-3.5 w-3.5 text-green-600" />
        : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

// ─── Status picker ────────────────────────────────────────────────────────────

function StatusPicker({
  currentStatus,
  selected,
  onSelect,
  transportMode,
}: {
  currentStatus: string;
  selected: string;
  onSelect: (s: string) => void;
  transportMode?: string | null;
}) {
  const choices = statusChoices(currentStatus);
  const steps = logisticsFlow(transportMode ?? "")
    ? remainingLogisticsStatuses(transportMode!, currentStatus)
    : choices ? [choices.primary, ...choices.exceptions] : [];
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-xs font-medium text-muted-foreground">Shipment milestones</legend>
      <div className="flex flex-wrap gap-2">
        {steps.map(step => {
          const Icon = milestoneIcon(step, transportMode ?? null);
          return <label key={step} className="cursor-pointer">
            <input className="peer sr-only" type="radio" name="shipment-milestone" value={step}
              checked={selected === step} onChange={() => onSelect(step)} />
            <span className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm transition-colors hover:bg-muted peer-checked:border-primary peer-checked:bg-primary/10 peer-checked:text-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
              <Icon aria-hidden="true" className="size-4 shrink-0" />{getStatusVisual(step).label}
            </span>
          </label>;
        })}
      </div>
    </fieldset>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function OrderDetailPage() {
  const reduceMotion = useReducedMotion();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { data: order, isLoading, error, refetch } = useOrder(id);
  const search = useSearch();
  const requestedTab = new URLSearchParams(search).get('tab');
  const tab = requestedTab === "communication" ? "activity" : jobTabs.find(item => item.value === requestedTab)?.value ?? "overview";
  const canManageBilling = user?.role === 'admin' || user?.role === 'owner';
  const notifications = useNotificationLogs(id);
  const finance = useQuery({
    queryKey: ['finance', 'costs', id],
    enabled: !!id && tab === 'financials',
    queryFn: () => apiFetch<JobFinancials>(`/api/finance/jobs/${id}/costs`),
  });
  const updateStatusMutation = useUpdateOrderStatus();
  const resendMutation = useSendNotification();
  const updateCustomer = useUpdateCustomer();

  const [statusForm, setStatusForm] = useState({
    status: "",
    exceptionType: "" as ShipmentExceptionType | "",
    customerExplanation: "",
    skipReason: "",
  });

  useEffect(() => {
    if (!order || isLogisticsTerminal(order.current_status) || isTerminal(order.current_status)) return;
    const recommended = logisticsFlow(order.transport_mode ?? "")
      ? nextLogisticsStatus(order.transport_mode ?? "", order.current_status)
      : statusChoices(order.current_status)?.primary;
    if (!recommended) return;
    setStatusForm((current) => ({ ...current, status: recommended }));
  }, [order?.current_status, order?.transport_mode]);
  const [supplierTracking, setSupplierTracking] = useState("");
  const [savingSupplierTracking, setSavingSupplierTracking] = useState(false);
  const [invoiceSubtotal, setInvoiceSubtotal] = useState("");
  const [invoiceCharges, setInvoiceCharges] = useState("0");
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [editOpen,setEditOpen]=useState(false);
  const [customerEditOpen,setCustomerEditOpen]=useState(false);
  const [customerForm,setCustomerForm]=useState({fullName:"",email:"",phone:"",companyName:"",address:""});
  const [editForm,setEditForm]=useState({orderReference:"",description:"",cargoType:"",serviceRequired:"",origin:"",destination:"",weight:"",dimensions:"",estimatedDeliveryDate:""});
  const [pieces, setPieces] = useState<NonNullable<NonNullable<typeof order>["shipment_boxes"]>>([]);
  const savePieces = useMutation({
    mutationFn: () => apiFetch(`/api/orders/${id}`, { method: "PUT", body: { shipmentBoxes: pieces } }),
    onSuccess: async () => { await refetch(); toast.success("Shipment pieces saved"); },
    onError: (error: Error) => toast.error(error.message),
  });
  const editOrder=useMutation({mutationFn:()=>apiFetch(`/api/orders/${id}`,{method:"PUT",body:editForm}),onSuccess:async()=>{await queryClient.invalidateQueries({queryKey:["order",id]});toast.success("Job updated");setEditOpen(false);refetch();},onError:(error:Error)=>toast.error(error.message)});
  const openOrderEdit=()=>{if(!order)return;setEditForm({orderReference:order.order_reference??"",description:order.description??"",cargoType:order.cargo_type??"",serviceRequired:order.service_required??"",origin:order.origin??"",destination:order.destination??"",weight:order.weight??"",dimensions:order.dimensions??"",estimatedDeliveryDate:order.estimated_delivery_date??""});setEditOpen(true);};
  const openCustomerEdit=()=>{if(!order?.customers)return;setCustomerForm({fullName:order.customers.full_name??"",email:order.customers.email??"",phone:order.customers.phone??"",companyName:order.customers.company_name??"",address:order.customers.address??""});setCustomerEditOpen(true);};
  const saveCustomer=(e:React.FormEvent)=>{e.preventDefault();if(!order?.customers||!user)return;updateCustomer.mutate({id:order.customers.id,business_id:user.businessId,full_name:customerForm.fullName,email:customerForm.email,phone:customerForm.phone||undefined,company_name:customerForm.companyName||undefined,address:customerForm.address||undefined},{onSuccess:async()=>{await queryClient.invalidateQueries({queryKey:["order",id]});toast.success("Customer information updated");setCustomerEditOpen(false);refetch();},onError:()=>toast.error("Failed to update customer information")});};
  const deleteOrder = useMutation({ mutationFn: () => apiFetch(`/api/orders/${id}`, { method: "DELETE" }), onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ["orders"] }); toast.success("Job and its linked invoice deleted"); navigate("/orders"); }, onError: (error: Error) => toast.error(error.message) });
  const invoiceStatus = (order as (typeof order & { invoice_status?: string | null }))?.invoice_status ?? null;
  const isPostpaid = order?.billing_type === "POSTPAID";
  const isDelivered = order ? isLogisticsTerminal(order.current_status) && order.current_status !== "CANCELLED" : false;
  // Billing status is tracked separately from the shipment status. Prefer the
  // stored billing_status; fall back to deriving from the invoice for legacy
  // Jobs whose column wasn't backfilled.
  const rawBilling = order?.billing_status ?? "NOT_INVOICED";
  const billingStatus =
    rawBilling === "NOT_INVOICED" && order?.invoice_id
      ? invoiceStatus === "paid" ? "PAID" : invoiceStatus === "sent" || invoiceStatus === "overdue" ? "AWAITING_PAYMENT" : "INVOICED"
      : rawBilling;
  const BILLING_LABEL: Record<string, string> = { NOT_INVOICED: "Not yet invoiced", INVOICED: "Invoiced", AWAITING_PAYMENT: "Awaiting payment", PAID: "Paid" };
  const billingLabel = BILLING_LABEL[billingStatus] ?? "Not yet invoiced";
  // POSTPAID Jobs are never gated on payment - they're invoiced after delivery.
  // PREPAID Jobs need a paid (or absent, for legacy) invoice before the shipment
  // can progress. Billing and shipment are otherwise independent.
  const paymentConfirmed = isPostpaid || !order?.invoice_id || invoiceStatus === "paid";
  // Supplier tracking is optional and never blocks shipment progression.
  const saveSupplierTracking = async () => {
    if (!id || !supplierTracking.trim()) return;
    setSavingSupplierTracking(true);
    try {
      await apiFetch(`/api/orders/${id}/supplier-tracking`, { method: "POST", body: { supplierTrackingNumber: supplierTracking } });
      toast.success("Supplier tracking number saved"); setSupplierTracking(""); refetch();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Failed to save supplier tracking number"); }
    finally { setSavingSupplierTracking(false); }
  };
  const createInvoice = async (send = false) => {
    if (!id || !invoiceSubtotal.trim()) return; if ((Number(invoiceSubtotal) || 0) + (Number(invoiceCharges) || 0) <= 0) { toast.error("Invoice total must be greater than 0."); return; } if ((Number(invoiceSubtotal) || 0) + (Number(invoiceCharges) || 0) > 10000000) { toast.error("Invoice total cannot exceed ZAR 10,000,000."); return; }
    setCreatingInvoice(true);
    try {
      const invoice = await apiFetch<{id:string}>("/api/invoices", { method: "POST", body: { orderId: id, subtotal: invoiceSubtotal, additionalCharges: invoiceCharges, currency: "ZAR" } });
      if (send) {
        // Close-the-job flow: create the invoice and email it to the customer
        // in one action, then open it so the admin can confirm payment later.
        try {
          const sendRes = await apiFetch<{ emailStatus?: string }>(`/api/invoices/${invoice.id}/send`, { method: "POST" });
          if (sendRes?.emailStatus === "failed") {
            toast.warning("Invoice created, but the email couldn't be sent. Payment can still be confirmed. Open the invoice to resend.");
          } else {
            toast.success("Invoice created and emailed to the customer");
          }
        } catch {
          toast.warning("Invoice created, but the email couldn't be sent. Open it to resend.");
        }
      } else {
        toast.success("Draft invoice generated");
      }
      refetch();
      navigate(`/invoices/${invoice.id}`);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Failed to generate invoice"); }
    finally { setCreatingInvoice(false); }
  };

  const handleStatusUpdate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusForm.status || !user || updateStatusMutation.isPending) return;
    updateStatusMutation.mutate(
      {
        orderId: id!,
        businessId: user!.businessId,
        status: statusForm.status,
        exceptionType: statusForm.exceptionType || undefined,
        message: statusForm.exceptionType ? statusForm.customerExplanation || undefined : undefined,
        notifyCustomer: true,
        skipReason: statusForm.skipReason || undefined,
        userId: user!.id,
      },
      {
        onSuccess: (data) => {
          if (data?.emailStatus === "limit_reached") {
            toast.warning(
              `Status updated, but the status update wasn't sent - you've reached this month's status-update limit (${data.emailUsage ?? ""}/${data.emailLimit ?? ""}). Upgrade to keep notifying customers.`,
            );
          } else if (data?.emailStatus === "failed") {
            toast.warning(`Status updated to "${statusForm.status}", but the status update failed to send.`);
          } else {
            toast.success(`Status updated to "${statusForm.status}". Customer will be notified.`);
          }
          setStatusForm({ status: statusForm.status, exceptionType: "", customerExplanation: "", skipReason: "" });
          refetch();
          notifications.refetch();
        },
        onError: () => toast.error("Failed to update status"),
      }
    );
  };

  const handleResend = () => {
    resendMutation.mutate(
      { orderId: id! },
      {
        onSuccess: (data) => {
          if (data?.emailStatus === "limit_reached") {
            toast.warning(
              data.message ||
                "Monthly status-update limit reached. Upgrade to send more.",
            );
          } else if (!data?.success) {
            toast.error(data?.message || "Failed to resend status update");
          } else {
            toast.success("Status update resent to customer");
          }
          refetch();
          notifications.refetch();
        },
        onError: () => toast.error("Failed to resend status update"),
      }
    );
  };

  if (isLoading) {
    return (
      <div role="status" aria-label="Loading job details" className="space-y-4">
        <div aria-hidden="true" className="space-y-3 border-b pb-4">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-4 w-40" />
          <div className="flex flex-wrap gap-4">{jobTabs.slice(0, 4).map(item => <Skeleton key={item.value} className="h-4 w-16" />)}</div>
        </div>
        <div aria-hidden="true" className="flex justify-between gap-3 overflow-hidden rounded-xl border p-4">
          {jobTabs.map(item => <div key={item.value} className="grid min-w-16 justify-items-center gap-2"><Skeleton className="size-8 rounded-full" /><Skeleton className="h-3 w-16" /></div>)}
        </div>
        <Skeleton aria-hidden="true" className="h-48 w-full rounded-xl" />
      </div>
    );
  }

  if (error && !order && !(error instanceof ApiError && error.status === 404)) return <EmptyState icon={<TriangleAlert className="size-8" />} title="Could not load this job" description="Check your connection and try again." action={<Button onClick={() => refetch()}>Try again</Button>} />;

  if (!order) {    return (
      <EmptyState
        icon={<PackageX className="h-12 w-12" />}
        title="Job not found"
        description="Check the job reference or return to Jobs."
        action={
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link href="/orders"><ArrowLeft className="h-4 w-4" /> Back to jobs</Link>
          </Button>
        }
      />
    );
  }


  const events = order.tracking_events as JobEvent[];
  const terminal = logisticsFlow(order.transport_mode ?? "") ? isLogisticsTerminal(order.current_status) : isTerminal(order.current_status);
  const recommendation = logisticsFlow(order.transport_mode ?? "")
    ? nextLogisticsStatus(order.transport_mode ?? "", order.current_status)
    : statusChoices(order.current_status)?.primary;
  const selectedForwardIndex = order.transport_mode
    ? remainingLogisticsStatuses(order.transport_mode, order.current_status).indexOf(statusForm.status)
    : -1;
  const skipsMultipleStages = selectedForwardIndex > 0;
  const reference = order.job_number ?? order.order_reference ?? order.tracking_id;
  const client = order.customers;
  const ModeIcon = order.transport_mode === "AIR" ? Plane : order.transport_mode === "SEA" ? Ship : Truck;
  const mode = TRANSPORT_MODE_LABELS[order.transport_mode as TransportMode] ?? order.transport_mode;
  const route = [order.origin, order.destination].filter(Boolean).join(" → ");
  const eta = order.estimated_delivery_date;
  const etaDeadline = eta ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(eta) ? `${eta}T23:59:59` : eta) : NaN;
  const pastEta = !terminal && Number.isFinite(etaDeadline) && etaDeadline < Date.now();
  const latestIssue = events[0]?.exception_type;
  const awaitingSupplier = !terminal && order.current_status === "PENDING_TRACKING_NUMBER" && !order.supplier_tracking_number;

  function goToTab(value: string) {
    const params = new URLSearchParams(search);
    if (value === "overview") params.delete("tab");
    else params.set("tab", value);
    const query = params.toString();
    navigate(`/orders/${id}${query ? `?${query}` : ""}`);
  }

  const shipment = (
    <JobPanel title="Shipment details" icon={Package}>
      <JobFacts rows={[
        ["Freight mode", mode], ["Cargo", order.cargo_type], ["Service", order.service_required],
        ["Pieces", order.shipment_boxes?.length || null], ["Total weight", order.weight],
        ["Dimensions", order.dimensions], ["Origin", order.origin], ["Destination", order.destination],
        ["Estimated arrival", eta ? displayDate(eta, "dd MMM yyyy", eta) : null],
      ]} />
      {order.description && <p className="mt-3 whitespace-pre-wrap text-sm text-muted-foreground">{order.description}</p>}
    </JobPanel>
  );
  const customer = (
    <JobPanel title="Client" icon={UserRound}>
      {client ? <>
        <JobFacts rows={[["Name", client.full_name], ["Company", client.company_name], ["Email", client.email], ["Phone", client.phone], ["Address", client.address]]} />
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" size="sm" asChild><Link href={`/customers/${client.id}`}>Open client <ExternalLink className="size-3.5" /></Link></Button>
          <Button variant="ghost" size="sm" onClick={openCustomerEdit}><Pencil className="size-3.5" /> Edit client</Button>
        </div>
      </> : <p className="text-sm text-muted-foreground">No client is linked to this job.</p>}
    </JobPanel>
  );
  const tracking = (
    <JobPanel title="Supplier tracking" icon={ScanBarcode}>
      {order.supplier_tracking_number ? <p className="break-all font-mono text-sm">{order.supplier_tracking_number}</p>
        : order.transport_mode && !terminal && paymentConfirmed ? (
          <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); if (!savingSupplierTracking) void saveSupplierTracking(); }}>
            <div className="min-w-40 flex-1 space-y-1"><Label htmlFor="supplier-reference">Supplier reference</Label><Input id="supplier-reference" value={supplierTracking} onChange={e => setSupplierTracking(e.target.value)} /></div>
            <Button size="sm" disabled={savingSupplierTracking || !supplierTracking.trim()}>
              <Plus className="size-4" />{savingSupplierTracking ? "Saving…" : awaitingSupplier ? "Save and mark received" : "Save reference"}
            </Button>
          </form>
        ) : <p className="text-sm text-muted-foreground">{!paymentConfirmed && !terminal ? "Confirm payment before adding supplier tracking." : "No supplier reference recorded."}</p>}
    </JobPanel>
  );
  const billing = (
    <JobPanel title="Billing" icon={CreditCard}>
      <JobFacts rows={[["Payment terms", isPostpaid ? "Postpaid" : "Prepaid"], ["Billing status", billingLabel],
        ["Invoice status", invoiceStatus], ["Payment confirmation", invoiceStatus === "paid" ? "Confirmed" : null]]} />
      {order.invoice_id && <Button variant="outline" size="sm" className="mt-3" asChild><Link href={`/invoices/${order.invoice_id}`}>Open invoice <ExternalLink className="size-3.5" /></Link></Button>}
      {!order.invoice_id && canManageBilling && <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium">Generate invoice</summary>
        <form className="mt-3 space-y-2" onSubmit={e => { e.preventDefault(); if (!creatingInvoice) void createInvoice(isPostpaid && isDelivered); }}>
          <Label htmlFor="invoice-subtotal">Subtotal (ZAR)</Label>
          <Input id="invoice-subtotal" type="number" min="0" step="0.01" required value={invoiceSubtotal} onChange={e => setInvoiceSubtotal(e.target.value)} />
          <Label htmlFor="invoice-charges">Additional charges (ZAR)</Label>
          <Input id="invoice-charges" type="number" min="0" step="0.01" value={invoiceCharges} onChange={e => setInvoiceCharges(e.target.value)} />
          <Button size="sm" disabled={creatingInvoice || !invoiceSubtotal.trim()}>{creatingInvoice ? "Working…" : isPostpaid && isDelivered ? "Create and send invoice" : "Generate draft invoice"}</Button>
        </form>
      </details>}
    </JobPanel>
  );
  const communications = (
    <JobPanel title="Client status updates" icon={Mail}>
      {notifications.isPending ? <Skeleton className="h-20 w-full" />
        : notifications.isError && !notifications.data ? <Button variant="outline" size="sm" onClick={() => notifications.refetch()}>Retry loading updates</Button>
        : notifications.data?.length ? (
          <ul className="divide-y divide-border/60">
            {notifications.data.map(notif => (
              <li key={notif.id} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0"><p className="break-words text-sm font-medium">{notif.subject}</p><p className="break-words text-xs text-muted-foreground">{notif.recipient} · {displayDate(notif.created_at, "dd MMM yyyy · HH:mm")}</p></div>
                <span className={`shrink-0 text-xs font-medium capitalize ${notif.status === "sent" ? "text-emerald-700 dark:text-emerald-400" : notif.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{notif.status}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No email updates recorded.</p>}
      <Button variant="outline" size="sm" className="mt-3" onClick={handleResend} disabled={resendMutation.isPending}><Send className="size-4" />{resendMutation.isPending ? "Sending…" : "Resend latest update"}</Button>
    </JobPanel>
  );

  return (
    <div className="space-y-4 pb-8">
      <header className="space-y-3">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Link href="/orders" className="inline-flex items-center gap-2 rounded py-1 font-medium hover:text-foreground"><ArrowLeft className="size-4" /> Jobs</Link>
          <span aria-hidden="true">/</span><span aria-current="page" className="break-all">{reference}</span>
        </nav>
        <div className="overflow-hidden rounded-xl bg-slate-950 bg-cover bg-center text-white" style={{ backgroundImage: "linear-gradient(90deg, rgb(2 6 23 / 92%), rgb(2 6 23 / 65%)), url('/order-overview-background.png')" }}>
        <div className="flex items-start justify-between gap-4 px-4 py-5 sm:px-6 sm:py-6">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-semibold tracking-tight sm:text-3xl">{reference}</h1>
            {client && <p className="mt-1 text-sm text-slate-200">{[client.full_name, client.company_name].filter(Boolean).join(" · ")}</p>}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="icon" className="border-white/25 bg-black/30 text-white hover:bg-black/50 hover:text-white" aria-label="Job actions"><Ellipsis className="size-5" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={openOrderEdit}><Pencil className="size-4" /> Edit shipment</DropdownMenuItem>
              {canManageBilling && <DropdownMenuItem className="text-destructive" disabled={deleteOrder.isPending} onSelect={() => {
                if (window.confirm(`Permanently delete job ${reference}, its linked invoice, and tracking history?`)) deleteOrder.mutate();
              }}><Trash2 className="size-4" /> Delete job</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-t border-white/15 bg-black/20 px-4 py-3 text-xs text-slate-100 sm:px-6">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {mode && <span className="inline-flex items-center gap-1.5"><ModeIcon className="size-4" />{mode}</span>}
            {route && <span className="inline-flex items-center gap-1.5"><Route className="size-4 shrink-0" />{route}</span>}
            <span className="inline-flex items-center gap-1.5"><Clock className="size-4" /> ETA {eta ? displayDate(eta, "dd MMM yyyy", eta) : "pending"}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <span className="inline-flex items-center gap-1.5"><Receipt className="size-4" />{billingLabel}</span>
            <StatusBadge status={order.current_status} />
          </div>
        </div>
        </div>
      </header>

      <Tabs value={tab} onValueChange={goToTab} activationMode="manual">
        <div className="overflow-x-auto px-1 py-1">
          <LayoutGroup id="job-sections">
          <TabsList aria-label="Job sections" className="h-auto min-w-max justify-start gap-0.5 rounded-full bg-muted/80 p-1">
            {jobTabs.map(({ value, label, icon: Icon }) => (
              <TabsTrigger key={value} value={value} className="relative isolate min-h-10 gap-2 rounded-full px-3 py-2 text-xs motion-reduce:transition-none data-[state=active]:bg-transparent data-[state=active]:shadow-none sm:px-4 sm:text-sm">
                {tab === value && <motion.span aria-hidden="true" layoutId="active-tab"
                  transition={{ duration: reduceMotion ? 0 : 0.2, ease: "easeOut" }}
                  className="absolute inset-0 -z-10 rounded-full bg-background shadow-sm ring-1 ring-black/5 dark:ring-white/10" />}
                <Icon aria-hidden="true" className="size-4 shrink-0" /><span>{label}</span>
              </TabsTrigger>
            ))}
          </TabsList>
          </LayoutGroup>
        </div>
        <TabsContent value="overview" className={jobTabContent}>
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,13fr)_minmax(0,7fr)]">
              <JobPanel title="Next action" icon={Send}>
                {!paymentConfirmed ? <>
                  <p className="mb-3 flex items-center gap-2 text-sm"><Lock className="size-4" /> Confirm payment before updating this prepaid shipment.</p>
                  {order.invoice_id && <Button size="sm" asChild><Link href={`/invoices/${order.invoice_id}`}>Open invoice</Link></Button>}
                </> : terminal ? (
                  <p className="flex items-center gap-2 text-sm"><CircleCheck className="size-4" /> {isDelivered ? "Shipment complete." : getStatusVisual(order.current_status).label}</p>
                ) : recommendation ? <>
                <form onSubmit={handleStatusUpdate} className="space-y-3">
                  {/* Status selection */}
                    <StatusPicker
                      currentStatus={order.current_status}
                      selected={statusForm.status}
                      onSelect={(s) => setStatusForm(f => ({ ...f, status: s }))}
                      transportMode={order.transport_mode}
                    />
                    {!statusForm.status && (
                      <p className="text-xs text-muted-foreground">
                        Select a milestone to continue.
                      </p>
                    )}

                  <details className="space-y-2">
                    <summary className="cursor-pointer text-sm font-medium">Report an issue <ChevronDown className="inline size-4" /></summary>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-normal text-muted-foreground">Issue / Reason <span className="text-muted-foreground/60">(optional)</span></Label>
                    <select
                      value={statusForm.exceptionType}
                      onChange={e => {
                        const exceptionType = e.target.value as ShipmentExceptionType | "";
                        setStatusForm(f => ({
                          ...f,
                          exceptionType,
                          customerExplanation: exceptionType ? shipmentExceptionExplanation(exceptionType) : "",
                        }));
                      }}
                      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <option value="">None</option>
                      {SHIPMENT_EXCEPTION_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
                    </select>
                  </div>

                  {statusForm.exceptionType && (
                    <div className="space-y-1.5 rounded-2xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900 dark:bg-amber-950/20">
                      <Label className="text-xs font-semibold text-amber-950 dark:text-amber-100">Customer explanation</Label>
                      <textarea
                        value={statusForm.customerExplanation}
                        onChange={e => setStatusForm(f => ({ ...f, customerExplanation: e.target.value }))}
                        rows={3}
                        maxLength={2000}
                        className="flex w-full resize-none rounded-md border border-amber-200 bg-background px-3 py-2 text-sm leading-5 shadow-sm outline-none focus-visible:ring-1 focus-visible:ring-ring dark:border-amber-900"
                      />
                      <p className="text-[11px] text-amber-800 dark:text-amber-300">This appears in the customer timeline and notification.</p>
                    </div>
                  )}

                  </details>

                  {skipsMultipleStages && (
                    <div className="space-y-1.5">
                      <Label className="text-xs font-normal text-muted-foreground">Reason for skipping <span className="text-muted-foreground/60">(optional)</span></Label>
                      <Input value={statusForm.skipReason} onChange={e => setStatusForm(f => ({ ...f, skipReason: e.target.value }))} maxLength={500} placeholder="For the internal audit trail" />
                    </div>
                  )}

                  {/* Submit */}
                  <Button
                    type="submit"
                    disabled={!statusForm.status || updateStatusMutation.isPending}
                    size="lg"
                    className={`w-full gap-2 h-11 font-semibold transition-colors sm:w-auto ${
                      statusForm.status && !updateStatusMutation.isPending
                        ? "bg-foreground text-background hover:bg-foreground/90 border-transparent"
                        : ""
                    }`}
                  >
                    <Send className="h-4 w-4" />
                    {updateStatusMutation.isPending
                      ? "Updating status…"
                      : `Mark as ${getStatusVisual(statusForm.status).label.toLowerCase()}`}
                  </Button>
                </form>
                </> : <p className="text-sm text-muted-foreground">No shipment transitions are available.</p>}
              </JobPanel>
              {customer}
          </div>
          <ShipmentJourney status={order.current_status} mode={order.transport_mode} events={events} />
          {(pastEta || !paymentConfirmed || awaitingSupplier || latestIssue) && (
            <JobPanel title="Requires attention" icon={TriangleAlert}>
              <ul className="space-y-2 text-sm">
                {pastEta && <li>Estimated arrival has passed. Check the latest carrier update and revise the ETA. <button className="font-medium underline" onClick={openOrderEdit}>Edit shipment</button></li>}
                {!paymentConfirmed && <li>Prepaid invoice outstanding. Confirm payment to unlock shipment updates. <button className="font-medium underline" onClick={() => goToTab("financials")}>Review billing</button></li>}
                {awaitingSupplier && <li>Supplier tracking is pending. Add the reference when the supplier confirms receipt. <button className="font-medium underline" onClick={() => goToTab("shipment")}>Open tracking</button></li>}
                {latestIssue && <li>{shipmentExceptionLabel(latestIssue)} was recorded in the latest update. Review the event and confirm the current position with the carrier. <button className="font-medium underline" onClick={() => goToTab("activity")}>View activity</button></li>}
              </ul>
            </JobPanel>
          )}
        </TabsContent>

        <TabsContent value="shipment" className={jobTabContent}>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {shipment}
            <JobPanel title="Shipment pieces" icon={Boxes}>
              <ShipmentPieces boxes={order.shipment_boxes} />
              <details className="mt-3" onToggle={event => { if (event.currentTarget.open) setPieces(order.shipment_boxes ?? [{ weightKg: 0 }]); }}>
                <summary className="cursor-pointer text-sm font-medium">{order.shipment_boxes?.length ? "Edit pieces" : "Add shipment pieces"}</summary>
                <form className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); if (!savePieces.isPending) savePieces.mutate(); }}>
                  {pieces.map((piece, index) => (
                    <fieldset key={index} disabled={savePieces.isPending} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <legend className="mb-2 text-sm font-medium">Piece {index + 1}</legend>
                      {([["weightKg", "Weight (kg)"], ["lengthCm", "Length (cm)"], ["widthCm", "Width (cm)"], ["heightCm", "Height (cm)"]] as const).map(([key, label]) => (
                        <label key={key} className="space-y-1 text-xs">{label}<Input type="number" min="0.001" step="any" required={key === "weightKg"} value={piece[key] || ""} onChange={event => {
                          const value = event.currentTarget.valueAsNumber;
                          setPieces(rows => rows.map((row, i) => i === index ? { ...row, [key]: Number.isFinite(value) ? value : key === "weightKg" ? 0 : undefined } : row));
                        }} /></label>
                      ))}
                      {pieces.length > 1 && <Button type="button" size="sm" variant="ghost" onClick={() => setPieces(rows => rows.filter((_, i) => i !== index))}>Remove piece</Button>}
                    </fieldset>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={pieces.length >= 200 || savePieces.isPending} onClick={() => setPieces(rows => [...rows, { weightKg: 0 }])}>Add piece</Button>
                    <Button size="sm" disabled={!pieces.length || savePieces.isPending}>{savePieces.isPending ? "Saving…" : "Save pieces"}</Button>
                  </div>
                </form>
              </details>
            </JobPanel>
            {tracking}
            <JobPanel title="Freightics tracking" icon={MapPin}>
              <div className="flex flex-wrap items-center gap-2"><span className="break-all font-mono text-sm">{order.tracking_id}</span><CopyButton text={order.tracking_id} /></div>
              <Link href={`/track/${encodeURIComponent(order.tracking_id)}`} className="mt-2 inline-flex items-center gap-1 text-sm text-primary hover:underline">Open tracking <ExternalLink className="size-3.5" /></Link>
            </JobPanel>
          </div>
        </TabsContent>
        <TabsContent value="documents" className={jobTabContent}>
          <JobDocuments id={order.id} isOwner={user?.role === "owner"} />
        </TabsContent>
        <TabsContent value="financials" className={jobTabContent}>
          <div className="grid items-start gap-4 lg:grid-cols-2">{billing}
            <JobPanel title="Job profitability" icon={Receipt}>
              {finance.isPending ? <Skeleton className="h-24 w-full" /> : finance.isError && !finance.data
                ? <Button variant="outline" size="sm" onClick={() => finance.refetch()}>Retry loading job costs</Button>
                : finance.data && <JobCosts data={finance.data} />}
            </JobPanel>
          </div>
        </TabsContent>
        <TabsContent value="activity" className={jobTabContent}>
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <JobTimeline events={events} mode={order.transport_mode} title="Shipment activity" />
            {communications}
          </div>
        </TabsContent>
      </Tabs>
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent
          overlayClassName="bg-black/35 backdrop-blur-md"
          className="max-h-[88vh] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-3xl border-border/70 p-0 shadow-2xl duration-300 sm:max-w-2xl"
        >
          <DialogHeader className="border-b px-7 py-6">
            <DialogTitle className="text-xl">Edit shipment</DialogTitle>
            <DialogDescription>Update the shipment information used across the job and invoice.</DialogDescription>
          </DialogHeader>
          <div className="overflow-y-auto px-7 py-6">
            <form className="space-y-5" onSubmit={e=>{e.preventDefault();editOrder.mutate();}}>
              <div className="grid gap-4 sm:grid-cols-2">
                {([['orderReference','Reference'],['cargoType','Cargo / invoice item'],['serviceRequired','Service required'],['origin','Origin'],['destination','Destination'],['weight','Weight'],['dimensions','Dimensions'],['estimatedDeliveryDate','Estimated delivery date']] as const).map(([key,label])=>(
                  <div className="space-y-1.5" key={key}>
                    <Label>{label}</Label>
                    <Input className="h-11 rounded-xl" type={key==='estimatedDeliveryDate'?'date':'text'} maxLength={key==='origin'||key==='destination'?100:undefined} value={editForm[key]} onChange={e=>setEditForm(f=>({...f,[key]:e.target.value}))}/>
                  </div>
                ))}
              </div>
              <div className="space-y-1.5">
                <Label>Description</Label>
                <textarea className="flex min-h-24 w-full resize-y rounded-xl border border-input bg-background px-3 py-2 text-sm shadow-sm outline-none focus-visible:ring-1 focus-visible:ring-ring" value={editForm.description} onChange={e=>setEditForm(f=>({...f,description:e.target.value}))}/>
              </div>
              <Button className="h-11 w-full rounded-xl" disabled={editOrder.isPending}>{editOrder.isPending?'Saving...':'Save shipment'}</Button>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      <Sheet open={customerEditOpen} onOpenChange={setCustomerEditOpen}><SheetContent className="w-full sm:w-[420px] overflow-y-auto"><SheetHeader><SheetTitle>Edit customer information</SheetTitle></SheetHeader><p className="mt-2 text-sm text-muted-foreground">Changes apply to this customer everywhere, including future invoices.</p><form className="mt-6 space-y-4" onSubmit={saveCustomer}><div className="space-y-1.5"><Label>Full name</Label><Input value={customerForm.fullName} onChange={e=>setCustomerForm(f=>({...f,fullName:e.target.value}))} required/></div><div className="space-y-1.5"><Label>Company</Label><Input value={customerForm.companyName} onChange={e=>setCustomerForm(f=>({...f,companyName:e.target.value}))} placeholder="Optional"/></div><div className="grid gap-4 sm:grid-cols-2"><div className="space-y-1.5"><Label>Email</Label><Input type="email" value={customerForm.email} onChange={e=>setCustomerForm(f=>({...f,email:e.target.value}))} required/></div><div className="space-y-1.5"><Label>Phone</Label><Input value={customerForm.phone} onChange={e=>setCustomerForm(f=>({...f,phone:e.target.value}))} placeholder="Optional"/></div></div><div className="space-y-1.5"><Label>Billing / delivery address</Label><textarea className="flex min-h-24 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm outline-none focus-visible:ring-1 focus-visible:ring-ring" value={customerForm.address} onChange={e=>setCustomerForm(f=>({...f,address:e.target.value}))} placeholder="Street, city, province, postal code"/></div><Button className="w-full rounded-xl" disabled={updateCustomer.isPending}>{updateCustomer.isPending?'Saving...':'Save customer information'}</Button></form></SheetContent></Sheet>

    </div>
  );
}

const jobTabs = [
  { value: "overview", label: "Overview", icon: LayoutDashboard },
  { value: "shipment", label: "Shipment Details", icon: Package },
  { value: "documents", label: "Documents", icon: FileText },
  { value: "financials", label: "Financials", icon: Receipt },
  { value: "activity", label: "Activity", icon: History },
];

const jobTabContent = "mt-4 space-y-4 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-200";

type JobEvent = {
  id: string;
  status: string;
  created_at: string;
  message?: string | null;
  exception_type?: string | null;
  location?: string | null;
};

type JobFinancials = {
  order: { revenue: number | null; currency: string };
  costs: { id: string; category: string; amount: number; currency: string; note: string | null }[];
  totalCost: number;
};

function JobPanel({ title, icon: Icon, children }: { title: string; icon: typeof Package; children: React.ReactNode }) {
  return <Card className="rounded-xl border-border/60 shadow-none">
    <CardHeader className="p-4 pb-2.5"><CardTitle className="flex items-center gap-2 text-sm font-semibold"><Icon aria-hidden="true" className="size-4 text-muted-foreground" />{title}</CardTitle></CardHeader>
    <CardContent className="p-4 pt-0">{children}</CardContent>
  </Card>;
}

function JobFacts({ rows }: { rows: [string, string | number | null | undefined][] }) {
  return <dl className="divide-y divide-border/50 text-sm">
    {rows.map(([label, value]) => <div key={label} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2 py-1.5">
      <dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words">{value ?? "—"}</dd>
    </div>)}
  </dl>;
}

function JobCosts({ data }: { data: JobFinancials }) {
  const { order, costs, totalCost } = data;
  const money = (value: number, currency = order.currency) => new Intl.NumberFormat("en-ZA", { style: "currency", currency }).format(value);
  const profit = order.revenue === null || costs.length === 0 ? null : order.revenue - totalCost;
  return <>
    <JobFacts rows={[
      ["Invoiced revenue", order.revenue === null ? null : money(order.revenue)], ["Job expenses", money(totalCost)],
      ["Gross profit", profit === null ? null : money(profit)],
      ["Profit margin", order.revenue && profit !== null ? `${(profit / order.revenue * 100).toFixed(1)}%` : null],
    ]} />
    {costs.length ? <ul className="mt-3 divide-y divide-border/50 text-sm">{costs.map(cost => <li key={cost.id} className="flex justify-between gap-3 py-2"><span>{cost.category}{cost.note && <small className="block text-muted-foreground">{cost.note}</small>}</span><span className="shrink-0 tabular-nums">{money(cost.amount, cost.currency)}</span></li>)}</ul>
      : <p className="mt-3 text-xs text-muted-foreground">No job expenses recorded.</p>}
    <Link href="/finance/jobs" className="mt-3 inline-flex items-center gap-1 text-sm text-primary hover:underline">Manage job costs <ExternalLink className="size-3.5" /></Link>
  </>;
}

function ShipmentJourney({ mode, status, events }: { mode: string | null; status: string; events: JobEvent[] }) {
  const modeFlow = logisticsFlow(mode ?? "");
  const flow = modeFlow ?? ORDER_STATUSES.filter(stage => !["Delayed", "Failed delivery", "Cancelled"].includes(stage));
  const currentStatus = modeFlow ? normalizeLogisticsStatus(status) : status;
  const index = flow.indexOf(currentStatus);
  const next = modeFlow ? nextLogisticsStatus(mode ?? "", status) : statusChoices(status)?.primary;
  const latestByStatus = new Map<string, JobEvent>();
  for (const event of events) {
    const stage = modeFlow ? normalizeLogisticsStatus(event.status) : event.status;
    if (!latestByStatus.has(stage)) latestByStatus.set(stage, event);
  }
  const start = Math.max(0, Math.min(index - 1, flow.length - 4));
  const nearby = index < 0 ? [currentStatus, ...(next ? [next] : [])] : flow.slice(start, start + 4);

  return <JobPanel title="Shipment journey" icon={Route}>
    <ol className="isolate flex rounded-xl bg-muted/35 px-1 py-4 sm:px-3">
      {nearby.map((stage, position) => {
        const current = stage === currentStatus;
        const isNext = stage === next;
        const event = latestByStatus.get(stage);
        const hasIssue = Boolean(event?.exception_type) || (current && index < 0);
        const Icon = hasIssue ? TriangleAlert : milestoneIcon(stage, mode);
        const reached = index >= 0 && start + position <= index;
        const tone = hasIssue ? "border-amber-500/30 bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200"
          : current ? "border-primary bg-primary text-primary-foreground shadow-md shadow-primary/20"
          : isNext ? "border-primary/35 bg-card text-primary"
          : reached ? "border-emerald-500/25 bg-card text-emerald-700 dark:text-emerald-400"
          : "border-border bg-card text-muted-foreground/65";
        return <li key={stage} aria-current={current ? "step" : undefined} className="relative min-w-0 flex-1 px-1 text-center">
          {position > 0 && <span aria-hidden="true" className={`absolute right-1/2 top-5 -z-10 w-full border-t-2 ${reached ? "border-emerald-500/45" : "border-dashed border-muted-foreground/30"}`} />}
          {position > 0 && <ArrowRight aria-hidden="true" className={`absolute left-0 top-5 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-card ${reached ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground/65"}`} />}
          <span className={`relative mx-auto grid size-10 place-items-center rounded-xl border ${tone}`}>
            <Icon aria-hidden="true" className="size-5" />
          </span>
          <p className={`mt-2 break-words text-xs ${current || isNext ? "font-semibold" : "text-muted-foreground"}`}>{getStatusVisual(stage).label}</p>
          {(current || isNext) && <span className="block text-[11px] text-muted-foreground">{current ? "Current" : "Next"}</span>}
          {current && event && <time dateTime={event.created_at} className="block text-[11px] text-muted-foreground">{displayDate(event.created_at, "dd MMM · HH:mm")}</time>}
        </li>;
      })}
    </ol>
    <details className="group mt-3 border-t border-border/60 pt-2">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-ring">
        <ChevronDown aria-hidden="true" className="size-4 group-open:rotate-180 motion-safe:transition-transform" /> All milestones
      </summary>
      <ol className="mt-2 divide-y divide-border/50">
        {flow.map(stage => {
          const event = latestByStatus.get(stage);
          const current = stage === currentStatus;
          const Icon = event?.exception_type ? TriangleAlert : milestoneIcon(stage, mode);
          return <li key={stage} aria-current={current ? "step" : undefined} className={`flex flex-wrap items-center gap-x-2 gap-y-1 py-2 text-xs ${current ? "font-semibold text-primary" : "text-muted-foreground"}`}>
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            <span>{getStatusVisual(stage).label}</span>
            {event && <time dateTime={event.created_at} className="ml-auto">{displayDate(event.created_at, "dd MMM · HH:mm")}</time>}
          </li>;
        })}
      </ol>
    </details>
  </JobPanel>;
}

function milestoneIcon(stage: string, mode: string | null) {
  const status = normalizeLogisticsStatus(stage.toUpperCase());
  if (status.includes("DELIVERED")) return CircleCheck;
  if (status.includes("ARRIVED")) return MapPin;
  if (status.includes("CUSTOMS")) return ShieldCheck;
  if (status.includes("WAREHOUSE") || status === "RECEIVED_FROM_SUPPLIER") return Warehouse;
  if (status === "LOADING") return Container;
  if (status === "PREPARING_FOR_SHIPMENT") return Boxes;
  if (status.includes("COLLECT")) return Truck;
  if (status.includes("TRANSIT") || status === "DEPARTED") return mode === "SEA" ? Ship : mode === "AIR" ? Plane : Truck;
  if (status.includes("PAYMENT") || status === "VAT_DUTY_PAID") return CreditCard;
  if (status.includes("CONFIRMED")) return ClipboardCheck;
  return getStatusVisual(stage).icon;
}

function ShipmentPieces({ boxes }: { boxes: { weightKg: number; lengthCm?: number; widthCm?: number; heightCm?: number }[] | null }) {
  const { businessName, logoUrl } = useTheme();
  if (!boxes?.length) return <p className="text-sm text-muted-foreground">No individual pieces recorded.</p>;

  return <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] gap-3">
    {boxes.map((box, index) => (
      <li key={index} className="min-w-0 rounded-lg bg-muted/40 px-2 py-3 text-center">
        <div aria-hidden="true" className="relative mx-auto mb-2 h-24 w-32">
          <div className="absolute inset-x-2 top-1 h-6 bg-gradient-to-b from-[#efd0a1] to-[#c99a65] [clip-path:polygon(15%_0,85%_0,100%_100%,0_100%)]" />
          <div className="absolute inset-x-2 bottom-1 top-7 rounded-b-sm border border-[#a67343] shadow-sm [background:repeating-linear-gradient(90deg,transparent_0_2px,#65401d10_2px_3px),linear-gradient(180deg,#dbb487,#c29868)]" />
          <div className="absolute left-1/2 top-1 h-6 w-5 -translate-x-1/2 bg-[#f1d8a9]/80 [clip-path:polygon(12%_0,88%_0,100%_100%,0_100%)]" />
          <div className="absolute left-1/2 top-7 h-2.5 w-5 -translate-x-1/2 rounded-b-sm bg-[#e5c58e]/90" />
          <div className="absolute right-4 top-2 w-9 skew-x-[16deg] rounded-[1px] bg-[#fff9ee] px-0.5 py-px text-left text-[5px] font-semibold leading-[1.1] text-[#503923] shadow-sm">
            <span className="block">PCS {index + 1}/{boxes.length}</span>
            <span className="block">{box.weightKg} kg</span>
          </div>
          <div className="absolute inset-x-4 bottom-2 flex h-11 items-center justify-center gap-1.5 text-[#342212]">
            {logoUrl && <img src={logoUrl} alt="" loading="lazy" className="size-6 shrink-0 object-contain mix-blend-multiply" />}
            <span className="line-clamp-2 min-w-0 break-words text-[10px] font-semibold leading-tight">{businessName}</span>
          </div>
        </div>
        <p className="text-sm font-medium">Piece {index + 1} <span className="font-normal text-muted-foreground">· {box.weightKg} kg</span></p>
        {box.lengthCm && box.widthCm && box.heightCm ? <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">{box.lengthCm} × {box.widthCm} × {box.heightCm} cm</p> : null}
      </li>
    ))}
  </ul>;
}

function JobTimeline({ events, mode, title }: { events: JobEvent[]; mode: string | null; title: string }) {
  return <JobPanel title={title} icon={History}>
    {!events.length ? <p className="text-sm text-muted-foreground">No shipment events recorded.</p> :
      <ol className="divide-y divide-border/60">{events.map((event, index) => {
        const Icon = event.exception_type ? TriangleAlert : milestoneIcon(event.status, mode);
        return <li key={event.id} className="relative flex gap-3 py-3 first:pt-1">
          <span aria-hidden="true" className={`grid size-8 shrink-0 place-items-center rounded-full ${index === 0 ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}><Icon className="size-4" /></span>
          {index < events.length - 1 && <span aria-hidden="true" className="absolute bottom-0 left-4 top-12 w-px bg-border" />}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3"><p className="text-sm font-semibold">{getStatusVisual(event.status).label}</p>
              <time dateTime={event.created_at} className="text-xs text-muted-foreground">{displayDate(event.created_at, "dd MMM yyyy · HH:mm")}</time>
            </div>
            {event.exception_type && <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">{shipmentExceptionLabel(event.exception_type)}</p>}
            {event.message && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{event.message}</p>}
            {event.location && <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="size-3" />{event.location}</p>}
          </div>
        </li>;
      })}</ol>}
  </JobPanel>;
}

type ShipmentDocuments = {
  days: number;
  invoice?: { id: string; invoiceNumber: string } | null;
  quotations: { id: string; reference: string }[];
  files: { name: string; url: string; expiresAt: string }[];
};

function JobDocuments({ id, isOwner }: { id: string; isOwner: boolean }) {
  const queryClient = useQueryClient();
  const [retention, setRetention] = useState("");
  const documents = useQuery({
    queryKey: ["shipment-documents", id],
    queryFn: () => apiFetch<ShipmentDocuments>(`/api/orders/${id}/documents`),
  });
  const save = useMutation({
    mutationFn: () => apiFetch("/api/settings/document-retention", { method: "PUT", body: { days: Number(retention) } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["shipment-documents"] });
      setRetention("");
      toast.success("Workspace document retention updated");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const data = documents.data;
  const records = [
    ...(data?.invoice ? [{ label: `Invoice · ${data.invoice.invoiceNumber}`, href: `/invoices/${data.invoice.id}`, pdf: true }] : []),
    ...(data?.quotations.map(quote => ({ label: `Quotation · ${quote.reference}`, href: `/quotes?quotation=${encodeURIComponent(quote.id)}` })) ?? []),
  ];

  return <JobPanel title="Shipment documents" icon={FileText}>
    {documents.isPending ? <Skeleton className="h-24 w-full" /> : !data ? (
      <Button size="sm" variant="outline" onClick={() => documents.refetch()}>Retry loading documents</Button>
    ) : <>
      {!records.length && !data.files.length && <p className="text-sm text-muted-foreground">No documents linked to this shipment.</p>}
      <ul className="divide-y divide-border/60">
        {records.map(record => <li key={record.href}><Link href={record.href} className="flex items-center gap-3 py-3 text-sm font-medium hover:underline">
          <DocumentIcon pdf={"pdf" in record} />
          <span className="min-w-0 flex-1 break-words">{record.label}</span><ExternalLink className="size-4 shrink-0" />
        </Link></li>)}
        {data.files.map(file => <li key={file.url}><a href={file.url} target="_blank" rel="noopener" className="flex items-center gap-3 py-3 text-sm hover:underline">
          <DocumentIcon pdf={/\.pdf$/i.test(file.name)} />
          <span className="min-w-0 flex-1 break-words">{file.name}<small className="block text-muted-foreground">Available until {displayDate(file.expiresAt, "dd MMM yyyy")}</small></span><ExternalLink className="size-4 shrink-0" />
        </a></li>)}
      </ul>
      {isOwner && <details className="mt-3 border-t pt-3">
        <summary className="cursor-pointer text-sm font-medium">File retention · {data.days} days</summary>
        <p className="my-2 text-xs text-muted-foreground">Applies to uploaded RFQ attachments across this workspace.</p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); if (!save.isPending && retention) save.mutate(); }}>
          <div className="space-y-1"><Label htmlFor="retention-days">Days after receipt</Label><Input id="retention-days" className="w-32" type="number" min="1" max="90" step="1" required value={retention || data.days} onChange={e => setRetention(e.target.value)} /></div>
          <Button size="sm" disabled={save.isPending || !retention || Number(retention) === data.days}>{save.isPending ? "Saving…" : "Save retention"}</Button>
        </form>
      </details>}
    </>}
  </JobPanel>;
}

function DocumentIcon({ pdf }: { pdf: boolean }) {
  return pdf
    ? <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-red-500/10 text-red-700 dark:text-red-400"><FaFilePdf aria-hidden="true" className="size-5" /><span className="sr-only">PDF</span></span>
    : <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"><FileText className="size-5" /></span>;
}

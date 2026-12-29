import { FreightRoute } from "@/components/freight-route";
import { Button } from "@/components/ui/button";
import { ConnectRfqWebsite } from "@/components/connect-rfq-website";
import { Skeleton } from "@/components/ui/skeleton";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  MoreHorizontal,
  Plus,
  LoaderCircle,
  Mail,
  Copy,
  UserPlus,
  UserCheck,
  AlertTriangle,
  CheckCircle2,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/contexts/auth-context";
import { useBusiness } from "@/hooks/use-supabase-queries";
import QuotationWorkspace from "./quotation-workspace";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CustomerSearch } from "@/components/customer-search";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { FileText, Package, Pencil, Receipt, Trash2 } from "lucide-react";

type Quote = {
  id: string;
  reference: string;
  status: string;
  currency: string;
  total: string;
  updatedAt: string;
  customerId: string | null;
  requestId?: string;
  jobId?: string | null;
  invoiceId?: string | null;
};
type Customer = {
  id: string;
  fullName: string;
  companyName?: string | null;
  email: string;
  phone?: string | null;
  address?: string | null;
};
type Request = {
  customerId?: string | null;
  id: string;
  source: string;
  subject?: string | null;
  createdAt?: string;
  status?: string;
  extractedData?: Record<string, unknown>;
};
const norm = (v: unknown) =>
  String(v ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const quotationFilters = [
  { value: "all", label: "All" },
  { value: "new", label: "New" },
  { value: "archived", label: "Archived" },
] as const;
const sourceLabels: Record<string, string> = {
  website: "Website enquiry",
  email: "Email enquiry",
  manual: "Manually created",
};

function enquiryTitle(request?: Request, fallback = "Freight enquiry") {
  const details = request?.extractedData;
  const value = (key: string) => typeof details?.[key] === "string" ? details[key].trim() : "";
  const cargo = value("cargoType") || value("cargoDescription") || value("goodsDescription");
  const origin = value("origin");
  const destination = value("destination");
  if (cargo) return cargo;
  if (origin || destination) return <FreightRoute origin={origin} destination={destination} mode={value("transportMode")} />;
  return request?.subject?.trim() || fallback;
}

const quotationStatusStyles: Record<string, { label: string; tone: string }> = {
  sent: { label: "Sent", tone: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" },
  accepted: { label: "Accepted", tone: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" },
  changes_requested: { label: "Revision requested", tone: "bg-amber-500/15 text-amber-900 dark:text-amber-300" },
  draft: { label: "Draft", tone: "bg-sky-500/10 text-sky-800 dark:text-sky-300" },
  rejected: { label: "Declined", tone: "bg-muted text-muted-foreground" },
  expired: { label: "Expired", tone: "bg-muted text-muted-foreground" },
  converted: { label: "Converted", tone: "bg-muted text-muted-foreground" },
  archived: { label: "Archived", tone: "bg-muted text-muted-foreground" },
};
const removableStatuses = new Set(["draft", "sent", "rejected", "expired", "changes_requested", "accepted", "converted"]);

export default function QuotesPage() {
  const { user } = useAuth();
  const { data: business } = useBusiness(user?.businessId);
  let website = "";
  try {
    const raw = business?.website_url?.trim();
    if (raw) {
      const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") website = parsed.href;
    }
  } catch { /* An invalid configured address is not rendered as a link. */ }
  const quotes = useQuery({
    queryKey: ["quotes"],
    queryFn: () => apiFetch<{ data: Quote[] }>("/api/quotes"),
  });
  const customers = useQuery({
    queryKey: ["customers"],
    queryFn: () => apiFetch<{ data: Customer[] }>("/api/customers?limit=200"),
  });
  const requests = useQuery({
    queryKey: ["quote-requests"],
    queryFn: () => apiFetch<{ data: Request[] }>("/api/quotes/requests"),
  });
  const [filter, setFilter] = useState<(typeof quotationFilters)[number]["value"]>("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const allQuotes = quotes.data?.data ?? [];
  const enquiries = requests.data?.data ?? [];
  const requestsById = new Map(enquiries.map(request => [request.id, request]));
  const linkedRequests = new Set(allQuotes.map(quote => quote.requestId));
  const matchesSource = (source?: string) => sourceFilter === "all" || sourceFilter === source;
  const visibleRequests = quotes.isSuccess
    ? enquiries.filter(request => !linkedRequests.has(request.id) && matchesSource(request.source) && ((filter === "archived") === (request.status === "archived")))
    : [];
  const visibleQuotes = filter === "new" ? [] : allQuotes.filter(quote => {
    const source = quote.requestId ? requestsById.get(quote.requestId)?.source : undefined;
    if (!matchesSource(source)) return false;
    return (filter === "archived") === (quote.status === "archived");
  });
  const [selectedQuote, setSelected] = useState<Quote | null>(null);
  const [, navigate] = useLocation();
  const search = new URLSearchParams(useSearch());
  const directQuote = search.get("quotation");
  const selected = selectedQuote ?? allQuotes.find(quote => quote.id === directQuote) ?? null;
  const [startEditing, setStartEditing] = useState(false);
  const [notice, setNotice] = useState("");
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; enquiry?: boolean } | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const [creating, setCreating] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [draftCustomer, setDraftCustomer] = useState<Customer | null>(null);
  const [activeRfq, setActiveRfq] = useState<Request | null>(null);
  const linkedCustomerId = activeRfq?.customerId;
  const linkedCustomer = useQuery({
    queryKey: ["rfq-linked-client", user?.businessId, linkedCustomerId],
    enabled: Boolean(linkedCustomerId),
    queryFn: () => apiFetch<Customer>(`/api/customers/${encodeURIComponent(linkedCustomerId ?? "")}`),
  });
  const name = (id: string | null) => {
    const client = customers.data?.data.find(item => item.id === id);
    return client?.companyName || client?.fullName || "Customer";
  };
  const request = selected?.requestId ? requestsById.get(selected.requestId) : undefined;
  const incoming = (request?.extractedData || {}) as Record<string, unknown>;
  const matches = useMemo(() => {
    if (!selected) return [];
    const q = norm(
      incoming.companyName || incoming.name || name(selected.customerId),
    );
    return (customers.data?.data || [])
      .map((c) => ({
        c,
        score: Math.max(
          norm(c.companyName).includes(q) || q.includes(norm(c.companyName))
            ? 0.86
            : 0,
          norm(c.email) === norm(incoming.email) ? 0.99 : 0,
        ),
      }))
      .filter((x) => x.score > 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  }, [selected, customers.data, incoming]);
  const copy = async (x: string) => {
    await navigator.clipboard?.writeText(x);
    setNotice("Quotation reference copied");
  };
  if (draftCustomer) return <QuotationWorkspace key={`new-${draftCustomer.id}`} startEditing initial={{customerId:draftCustomer.id, companyName:draftCustomer.companyName || draftCustomer.fullName, name:draftCustomer.fullName, email:draftCustomer.email, phone:draftCustomer.phone, address:draftCustomer.address, currency:"ZAR"}} close={()=>setDraftCustomer(null)} />;
  if (quotes.isLoading || requests.isLoading || (selected && customers.isLoading)) {
    return <div role="status" aria-label="Loading quotations" className="grid min-h-64 place-items-center"><LoaderCircle aria-hidden="true" className="size-7 text-muted-foreground motion-safe:animate-spin" /></div>;
  }
  if (selected) return <QuotationWorkspace key={selected.id} startEditing={startEditing} initial={{...incoming, quoteId:selected.id, customerId:selected.customerId, subject: request ? request.subject : undefined, companyName: incoming.companyName || incoming.name || (selected.customerId ? name(selected.customerId) : ""), currency: selected.currency}} close={() => { if (directQuote) navigate("/quotes", { replace: true }); setSelected(null); setStartEditing(false); quotes.refetch(); requests.refetch(); }} />;
  if (activeRfq && (!linkedCustomerId || linkedCustomer.data)) {
    const client = linkedCustomer.data;
    return <QuotationWorkspace key={activeRfq.id} startEditing initial={{
      name: client?.fullName, email: client?.email, phone: client?.phone, address: client?.address,
      ...activeRfq.extractedData,
      companyName: activeRfq.extractedData?.companyName || client?.companyName || activeRfq.extractedData?.name || client?.fullName, requestId: activeRfq.id, customerId: linkedCustomerId,
    }} close={() => { setActiveRfq(null); void quotes.refetch(); void requests.refetch(); }} />;
  }
  if (activeRfq) return <div className="space-y-4">
    <Button variant="ghost" onClick={() => setActiveRfq(null)}>Back to quotations</Button>
    {linkedCustomer.isError
      ? <div role="alert"><p>Couldn’t load the linked client.</p><Button variant="outline" onClick={() => linkedCustomer.refetch()}>Try again</Button></div>
      : <div role="status" aria-label="Loading client" className="grid min-h-48 place-items-center"><LoaderCircle className="size-7 motion-safe:animate-spin" /></div>}
  </div>;
  return (
    <div className="mx-auto max-w-6xl space-y-5 sm:p-4">
      <ConnectRfqWebsite mode="prompt" enabled={search.get("connect") === "website" ||
        allQuotes.some(quote => requests.data?.data.some(request => request.id === quote.requestId && request.source === "manual"))} />
      <div className="relative flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Quotations</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => { setCustomerSearch(""); setCreating(true); }}
            size="sm"
            variant="secondary"
            aria-label="Create quotation"
            className="group h-9 min-w-9 justify-start gap-0 rounded-full px-2.5 shadow-none"
          >
            <Plus className="h-4 w-4" />
            <span className="max-w-0 overflow-hidden whitespace-nowrap opacity-0 motion-safe:transition-[max-width,margin,opacity] motion-safe:duration-300 group-hover:ml-2 group-hover:max-w-40 group-hover:opacity-100 group-focus-visible:ml-2 group-focus-visible:max-w-40 group-focus-visible:opacity-100">Create quotation</span>
          </Button>
          <Dialog open={creating} onOpenChange={setCreating}>
            <DialogContent className="max-w-lg"><DialogHeader><DialogTitle>Select customer</DialogTitle><DialogDescription>A quotation must belong to a customer. Select their profile to prefill the quotation.</DialogDescription></DialogHeader>
              <CustomerSearch showRecent onSelect={customer=>{setDraftCustomer(customer);setCreating(false)}} />
              <p className="text-xs text-muted-foreground">Search your workspace customer directory to start a quotation.</p>
              <div className="flex items-center justify-between gap-3 pt-3"><Button variant="ghost" onClick={()=>setCreating(false)}>Cancel</Button><Button variant="secondary" asChild><Link href="/customers">Add customer in Clients</Link></Button></div>
            </DialogContent>
          </Dialog>
          <Dialog open={!!archiveTarget} onOpenChange={value=>{if(!value&&!archiving)setArchiveTarget(null)}}><DialogContent><DialogHeader><DialogTitle>{archiveTarget?.enquiry ? "Delete enquiry?" : "Delete quotation?"}</DialogTitle><DialogDescription>This moves the record to Archived and disables any shared quotation link. Linked jobs and invoices are retained.</DialogDescription></DialogHeader>{archiveError&&<p role="alert">{archiveError}</p>}<div className="flex justify-end gap-2"><Button variant="ghost" disabled={archiving} onClick={()=>setArchiveTarget(null)}>Cancel</Button><Button variant="destructive" disabled={archiving} onClick={async()=>{if(!archiveTarget)return;setArchiving(true);setArchiveError("");try{await apiFetch(`/api/quotes/${archiveTarget.enquiry ? "requests/" : ""}${archiveTarget.id}/archive`,{method:"POST"});await Promise.all([quotes.refetch(), requests.refetch()]);setArchiveTarget(null);setNotice("Moved to Archived")}catch(e){setArchiveError(e instanceof Error?e.message:"Unable to delete quotation")}finally{setArchiving(false)}}}>{archiving?"Deleting…":"Delete quotation"}</Button></div></DialogContent></Dialog>

        </div>
      </div>

      {notice && (
        <Button
          onClick={() => setNotice("")}
          className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700"
        >
          {notice}
        </Button>
      )}
      {quotes.isSuccess && requests.isSuccess && !quotes.data.data.length && !requests.data.data.length ? (
        <section className="rounded-2xl bg-card px-5 py-12 text-center sm:py-16">
          <h2 className="text-lg font-semibold">No quotations yet</h2>
          <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
            Freight enquiries appear here when they arrive in your RFQ Inbox.
          </p>
          <Button asChild size="sm" className="mt-5"><Link href="/settings#rfq-inbox">Open RFQ settings</Link></Button>
          <p className="mt-5 text-sm text-muted-foreground">
            Need help connecting your website? Email <a className="underline underline-offset-2" href="mailto:info@olyxee.com">info@olyxee.com</a>
            {" or "}<a className="underline underline-offset-2" href="tel:+27712233272">call +27 71 223 3272</a>
            {" or message us on "}<a className="underline underline-offset-2" href="https://wa.me/27712233272" target="_blank" rel="noopener noreferrer">WhatsApp</a>.
          </p>
        </section>
      ) : (
      <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
      <div role="group" aria-label="Quotation status" className="flex w-fit flex-wrap gap-1 rounded-lg bg-muted p-1">
        {quotationFilters.map(option => (
          <Button key={option.value} type="button" size="sm" variant="ghost"
            aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}
            className="h-8 rounded-md px-3 aria-pressed:bg-background aria-pressed:shadow-sm">
            {option.label}
          </Button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">Source</span>
        <select value={sourceFilter} onChange={event => setSourceFilter(event.target.value)} className="h-9 rounded-lg border border-input bg-background px-2 text-sm">
          <option value="all">All sources</option>
          {Object.entries(sourceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      </div>
      <div className="min-w-0 overflow-x-auto rounded-xl bg-card">
        {quotes.isError || requests.isError ? (
          <p role="alert" className="p-4 text-sm text-muted-foreground">Some quotation activity could not be loaded.</p>
        ) : quotes.isSuccess && requests.isSuccess && !visibleQuotes.length && !visibleRequests.length ? (
          <p role="status" className="p-6 text-center text-sm text-muted-foreground">
            {sourceFilter !== "all" ? "No enquiries or quotations match these filters." : filter === "new" ? "No new enquiries to prepare." : filter === "archived" ? "No archived quotations." : "No enquiries or quotations yet."}
          </p>
        ) : null}
        {(quotes.isLoading || visibleQuotes.length > 0 || visibleRequests.length > 0) && (
        <table className="w-full text-sm">
          <thead className="border-b bg-muted/30 text-left">
            <tr>
              <th className="p-3">Customer / RFQ</th>
              <th className="p-3">Source</th>
              <th className="p-3">Status</th>
              <th className="p-3">Value</th>
              <th className="hidden p-3 md:table-cell">Updated</th>
              <th className="w-12 p-3" />
            </tr>
          </thead>
          <tbody>
            {visibleRequests.map(request => (
              <tr key={`rfq-${request.id}`} className="border-b last:border-0 hover:bg-muted/40">
                <td className="min-w-28 p-3 font-medium">{enquiryTitle(request)}</td>
                <td className="p-3 text-muted-foreground">{sourceLabels[request.source] ?? "Source unknown"}</td>
                <td className="p-3"><span className="inline-flex rounded-full bg-violet-500/10 px-2.5 py-1 text-xs font-medium text-violet-800 dark:text-violet-300">{request.status === "archived" ? "Archived" : "New enquiry"}</span></td>
                <td className="p-3 text-muted-foreground">—</td>
                <td className="hidden p-3 text-muted-foreground md:table-cell">{request.createdAt ? new Date(request.createdAt).toLocaleString() : "—"}</td>
                <td className="p-3 text-right">{request.status !== "archived" && <div className="flex items-center justify-end gap-1">
                  <Button size="sm" variant="outline" onClick={() => setActiveRfq(request)}>Prepare quotation</Button>
                  {(user?.role === "owner" || user?.role === "admin") && <Button size="icon" variant="ghost" aria-label="Delete enquiry" title="Delete enquiry" className="text-destructive" onClick={() => { setArchiveError(""); setArchiveTarget({ id: request.id, enquiry: true }); }}><Trash2 className="size-4" /></Button>}
                </div>}</td>
              </tr>
            ))}
            {(quotes.isLoading || customers.isLoading) && Array.from({length:5},(_,i)=><tr key={`loading-${i}`} aria-hidden="true">{[0,1,2,3,4,5].map(j=><td key={j} className="p-3"><Skeleton className={j===5 ? "h-8 w-8" : "h-5 w-full max-w-40"}/></td>)}</tr>)}
            {!customers.isLoading && visibleQuotes.map((q) => (
              <tr
                key={q.id}
                onClick={event => {
                  if (!(event.target instanceof Element)) return;
                  if (!event.currentTarget.contains(event.target) || event.target.closest("a, button, [role='menuitem']")) return;
                  setSelected(q);
                }}
                className="cursor-pointer border-b last:border-0 hover:bg-muted/40 focus-within:bg-muted/30"
              >
                <td className="p-3 font-medium"><button type="button" onClick={() => setSelected(q)} className="block rounded-sm bg-transparent py-2 text-left text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{q.customerId ? name(q.customerId) : enquiryTitle(q.requestId ? requestsById.get(q.requestId) : undefined, q.reference)}</button></td>
                <td className="max-w-28 break-all p-2 text-muted-foreground sm:max-w-none sm:p-3">
                  {q.requestId && requestsById.get(q.requestId)?.source === "website" && website
                    ? <a href={website} target="_blank" rel="noopener noreferrer" className="text-foreground underline-offset-4 hover:underline">Website enquiry</a>
                    : sourceLabels[(q.requestId && requestsById.get(q.requestId)?.source) || ""] ?? "Source unknown"}
                </td>
                <td className="p-3">
                  <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${quotationStatusStyles[q.status]?.tone ?? "bg-muted text-muted-foreground"}`}>
                    {quotationStatusStyles[q.status]?.label ?? q.status.replaceAll("_", " ")}
                  </span>
                </td>
                <td className="p-3 font-medium">
                  {q.currency} {Number(q.total).toLocaleString()}
                </td>
                <td className="hidden p-3 text-muted-foreground md:table-cell">
                  {new Date(q.updatedAt).toLocaleString()}
                </td>
                <td className="p-3">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><button type="button" aria-label={`Actions for ${name(q.customerId)}`} className="flex h-10 w-10 items-center justify-center rounded-lg bg-transparent text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><MoreHorizontal className="h-4 w-4" /></button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end" sideOffset={6} className="w-56 rounded-xl border-0 bg-popover p-1.5 shadow-lg">
                      <DropdownMenuItem onSelect={() => { setStartEditing(false); setSelected(q); }} className="gap-3">
                        <FileText className="size-4" />View quotation
                      </DropdownMenuItem>
                      {(user?.role === "owner" || user?.role === "admin") && (q.status === "draft" || q.status === "changes_requested") && (
                        <DropdownMenuItem onSelect={() => { setStartEditing(true); setSelected(q); }} className="gap-3">
                          <Pencil className="size-4" />{q.status === "draft" ? "Edit draft" : "Revise quotation"}
                        </DropdownMenuItem>
                      )}
                      {(q.jobId || q.invoiceId) && <>
                        {q.jobId && <DropdownMenuItem asChild className="gap-3"><Link href={`/orders/${q.jobId}`}><Package className="size-4" />Open job</Link></DropdownMenuItem>}
                        {q.invoiceId && <DropdownMenuItem asChild className="gap-3"><Link href={`/invoices/${q.invoiceId}`}><Receipt className="size-4" />Open invoice</Link></DropdownMenuItem>}
                      </>}
                      {(["admin", "owner"].includes(user?.role || "") && removableStatuses.has(q.status)) && (
                        <>
                          <DropdownMenuSeparator className="mx-2 bg-muted" />
                          <DropdownMenuItem onSelect={() => { setArchiveError(""); setArchiveTarget(q); }} className="gap-3 rounded-lg px-3 py-2.5 text-destructive">
                            <Trash2 className="h-4 w-4" />Delete quotation
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        )}
      </div>
      </div>
      )}

    </div>
  );
}

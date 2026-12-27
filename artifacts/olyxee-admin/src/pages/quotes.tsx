import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  MoreHorizontal,
  Plus,
  Settings2,
  Mail,
  Copy,
  UserPlus,
  UserCheck,
  AlertTriangle,
  CheckCircle2,
  Globe,
  MessageCircle,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/contexts/auth-context";
import { useBusiness } from "@/hooks/use-supabase-queries";
import QuotationWorkspace from "./quotation-workspace";
import { RfqIntegrations } from "@/components/rfq-integrations";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CustomerSearch } from "@/components/customer-search";
import { RfqCustomerReview } from "@/components/rfq-customer-review";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Reply, Trash2, Archive } from "lucide-react";

type Quote = {
  id: string;
  reference: string;
  status: string;
  currency: string;
  total: string;
  updatedAt: string;
  customerId: string;
  requestId?: string;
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
  extractedData?: Record<string, unknown>;
};
const norm = (v: unknown) =>
  String(v ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const quotationFilters = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
] as const;
const closedStatuses = new Set(["accepted", "rejected", "expired", "converted", "archived"]);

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
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<(typeof quotationFilters)[number]["value"]>("all");
  const allQuotes = quotes.data?.data ?? [];
  const linkedRequests = new Set(allQuotes.map(quote => quote.requestId));
  const visibleRequests = filter === "closed" || !quotes.isSuccess
    ? []
    : (requests.data?.data ?? []).filter(request => !linkedRequests.has(request.id));
  const visibleQuotes = allQuotes.filter(quote =>
    filter === "all" || (filter === "closed") === closedStatuses.has(quote.status),
  );
  const [selected, setSelected] = useState<Quote | null>(null);
  const [startEditing, setStartEditing] = useState(false);
  const [notice, setNotice] = useState("");
  const [archiveTarget, setArchiveTarget] = useState<Quote | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const [creating, setCreating] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [draftCustomer, setDraftCustomer] = useState<Customer | null>(null);
  const [activeRfq,setActiveRfq] = useState<Request|null>(null);
  const [rfqCustomer,setRfqCustomer] = useState<Customer|null>(null);
  const name = (id: string) => {
    const c = customers.data?.data.find((x) => x.id === id);
    return c?.companyName || c?.fullName || "Customer";
  };
  const source = (id?: string) =>
    requests.data?.data.find((x) => x.id === id)?.source || "website";
  const request =
    selected && requests.data?.data.find((x) => x.id === selected.requestId);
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
  const send = async (id: string) => {
    setStartEditing(true);
    setSelected(quotes.data?.data.find(q => q.id === id) ?? null);
  };
  const copy = async (x: string) => {
    await navigator.clipboard?.writeText(x);
    setNotice("Quotation reference copied");
  };
  if (draftCustomer) return <QuotationWorkspace key={`new-${draftCustomer.id}`} startEditing initial={{customerId:draftCustomer.id, companyName:draftCustomer.companyName || draftCustomer.fullName, name:draftCustomer.fullName, email:draftCustomer.email, phone:draftCustomer.phone, address:draftCustomer.address, currency:"ZAR"}} close={()=>setDraftCustomer(null)} />;
  if (selected && (requests.isLoading || customers.isLoading)) return <section role="status" aria-label="Loading quotation" aria-busy="true" className="mx-auto max-w-4xl space-y-6 p-5"><span className="sr-only">Loading quotation details</span><div className="flex justify-between"><Skeleton className="h-9 w-28"/><Skeleton className="h-9 w-40"/></div><div aria-hidden="true" className="space-y-8 rounded-2xl bg-card p-8"><Skeleton className="h-14 w-36"/><Skeleton className="h-8 w-64 max-w-full"/>{[0,1,2].map(i=><div key={i} className="space-y-4"><Skeleton className="h-5 w-32"/><div className="grid grid-cols-2 gap-5">{[0,1,2,3].map(j=><div key={j} className="space-y-2"><Skeleton className="h-3 w-20"/><Skeleton className="h-9 w-full"/></div>)}</div></div>)}</div></section>;
  if (selected) return <QuotationWorkspace key={selected.id} startEditing={startEditing} initial={{...incoming, quoteId:selected.id, customerId:selected.customerId, subject: request ? request.subject : undefined, companyName: incoming.companyName || name(selected.customerId), currency: selected.currency}} close={() => { setSelected(null); setStartEditing(false); quotes.refetch(); requests.refetch(); }} />;
  if(activeRfq && rfqCustomer)return <QuotationWorkspace key={activeRfq.id} startEditing initial={{...activeRfq.extractedData,requestId:activeRfq.id,customerId:rfqCustomer.id,companyName:rfqCustomer.companyName || rfqCustomer.fullName,email:rfqCustomer.email}} close={()=>{setActiveRfq(null);setRfqCustomer(null);quotes.refetch();requests.refetch()}}/>;
  if(activeRfq)return <div className="space-y-4"><Button variant="ghost" onClick={()=>setActiveRfq(null)}>Back to quotations</Button><h2 className="text-xl font-semibold">{activeRfq.subject || "Freight enquiry"}</h2><RfqCustomerReview id={activeRfq.id} onLinked={customer=>{setRfqCustomer(customer);requests.refetch()}}/></div>;
  return (
    <div className="mx-auto max-w-6xl space-y-5 sm:p-4">
      <div className="relative flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Quotations</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => setOpen(!open)}
            variant="outline"
            size="sm"
            className="h-9 min-h-9 rounded-full px-3"
          >
            <Settings2 className="h-4 w-4" />
            Integrations
          </Button>
          <Button
            onClick={() => { setCustomerSearch(""); setCreating(true); }}
            size="sm"
            className="h-9 min-h-9 rounded-full bg-zinc-100 px-3 shadow-none dark:bg-zinc-800"
          >
            <Plus className="h-4 w-4" />
            New quotation
          </Button>
          <Dialog open={creating} onOpenChange={setCreating}>
            <DialogContent className="max-w-lg"><DialogHeader><DialogTitle>Select customer</DialogTitle><DialogDescription>A quotation must belong to a customer. Select their profile to prefill the quotation.</DialogDescription></DialogHeader>
              <CustomerSearch showRecent onSelect={customer=>{setDraftCustomer(customer);setCreating(false)}} />
              <p className="text-xs text-muted-foreground">Search your workspace customer directory to start a quotation.</p>
              <div className="flex items-center justify-between gap-3 pt-3"><Button variant="ghost" onClick={()=>setCreating(false)}>Cancel</Button><Button variant="secondary" asChild><Link href="/customers">Add customer in Clients</Link></Button></div>
            </DialogContent>
          </Dialog>
          <RfqIntegrations open={open} onClose={() => setOpen(false)} />
          <Dialog open={!!archiveTarget} onOpenChange={value=>{if(!value&&!archiving)setArchiveTarget(null)}}><DialogContent><DialogHeader><DialogTitle>Archive quotation?</DialogTitle><DialogDescription>The quotation and its history will be retained. Any customer access link will be revoked.</DialogDescription></DialogHeader>{archiveError&&<p role="alert">{archiveError}</p>}<div className="flex justify-end gap-2"><Button variant="ghost" disabled={archiving} onClick={()=>setArchiveTarget(null)}>Cancel</Button><Button disabled={archiving} onClick={async()=>{if(!archiveTarget)return;setArchiving(true);setArchiveError("");try{await apiFetch(`/api/quotes/${archiveTarget.id}/archive`,{method:"POST"});await quotes.refetch();setArchiveTarget(null)}catch(e){setArchiveError(e instanceof Error?e.message:"Unable to archive quotation")}finally{setArchiving(false)}}}>{archiving?"Archiving…":"Archive quotation"}</Button></div></DialogContent></Dialog>
          {false && (
            <div className="absolute right-28 top-12 z-20 w-64 rounded-xl border bg-popover p-2 shadow-xl">
              <p className="px-2 py-1 text-sm font-medium">RFQ sources</p>
              <div className="flex items-center gap-3 rounded-lg bg-muted/50 px-3 py-2">
                <Globe className="h-4 w-4 text-foreground" />
                <div>
                  <p className="text-sm font-medium">Custom website</p>
                  <p className="text-xs text-muted-foreground">
                    Connected and active
                  </p>
                </div>
                <span className="ml-auto h-2 w-2 rounded-full bg-emerald-500" />
              </div>
              <div className="flex items-center gap-3 px-3 py-2 opacity-45">
                <MessageCircle className="h-4 w-4" />
                <span className="text-sm">WhatsApp · Coming soon</span>
              </div>
            </div>
          )}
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
            Connect the quote request form on your existing website to receive freight enquiries here. Open Integrations to see the setup status.
          </p>
          <Button size="sm" className="mt-5" onClick={() => setOpen(true)}>View integrations</Button>
          <p className="mt-5 text-sm text-muted-foreground">
            Need help connecting your website? Email <a className="underline underline-offset-2" href="mailto:info@olyxee.com">info@olyxee.com</a>
            {" or "}<a className="underline underline-offset-2" href="tel:+27712233272">call +27 71 223 3272</a>
            {" or message us on "}<a className="underline underline-offset-2" href="https://wa.me/27712233272" target="_blank" rel="noopener noreferrer">WhatsApp</a>.
          </p>
        </section>
      ) : (
      <div className="space-y-2">
      <div role="group" aria-label="Quotation status" className="flex w-fit flex-wrap gap-1 rounded-lg bg-muted p-1">
        {quotationFilters.map(option => (
          <Button key={option.value} type="button" size="sm" variant="ghost"
            aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}
            className="h-8 rounded-md px-3 aria-pressed:bg-background aria-pressed:shadow-sm">
            {option.label}
          </Button>
        ))}
      </div>
      <div className="min-w-0 overflow-x-auto rounded-xl bg-card">
        {visibleRequests.map(r=><div key={r.id} className="flex items-center justify-between gap-3 p-4"><div><p className="font-medium">{r.subject || "Freight enquiry"}</p><p className="text-xs text-muted-foreground">Received RFQ · {r.source === "manual" ? "Entered by operator" : r.source}</p></div><Button onClick={()=>{setActiveRfq(r);setRfqCustomer(null)}}>Review RFQ</Button></div>)}
        {quotes.isError || (filter !== "closed" && requests.isError) ? (
          <p role="alert" className="p-4 text-sm text-muted-foreground">Some quotation activity could not be loaded.</p>
        ) : quotes.isSuccess && (filter === "closed" || requests.isSuccess) && !visibleQuotes.length && !visibleRequests.length ? (
          <p role="status" className="p-6 text-center text-sm text-muted-foreground">
            {filter === "closed" ? "No closed quotations." : "No open RFQs or quotations."}
          </p>
        ) : null}
        {(quotes.isLoading || visibleQuotes.length > 0) && (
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
                <td className="p-3 font-medium"><button type="button" onClick={() => setSelected(q)} className="block rounded-sm bg-transparent py-2 text-left text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{name(q.customerId)}</button></td>
                <td className="max-w-28 break-all p-2 text-muted-foreground sm:max-w-none sm:p-3">
                  {website ? <a href={website} target="_blank" rel="noopener noreferrer" className="normal-case text-foreground underline-offset-4 hover:underline">{website}</a> : <span className="normal-case">Website not configured</span>}
                </td>
                <td className="p-3">
                  <span className="rounded-full bg-muted px-2.5 py-1 text-xs capitalize">
                    {q.status.replaceAll("_", " ")}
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
                      <DropdownMenuItem onSelect={() => send(q.id)} className="gap-3 rounded-lg px-3 py-2.5 focus:bg-muted focus:text-foreground"><Reply className="h-4 w-4" />Reply with quotation</DropdownMenuItem>
                      <DropdownMenuSeparator className="mx-2 bg-muted" />
                      <DropdownMenuItem disabled className="gap-3 rounded-lg px-3 py-2.5"><Trash2 className="h-4 w-4" /><span>Delete<span className="block text-[11px] text-muted-foreground">Not connected yet</span></span></DropdownMenuItem>
                      {(["admin","owner"].includes(user?.role || "")) && <DropdownMenuItem disabled={!["draft","rejected","expired","changes_requested"].includes(q.status)} onSelect={()=>{setArchiveError("");setArchiveTarget(q)}} className="gap-3 rounded-lg px-3 py-2.5"><Archive className="h-4 w-4" />Archive quotation</DropdownMenuItem>}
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

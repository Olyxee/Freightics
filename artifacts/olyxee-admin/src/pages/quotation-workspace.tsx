import { FreightRoute } from "@/components/freight-route";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoaderCircle, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useState, useEffect } from "react";
import { apiFetch } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@/contexts/theme-context";
import { useAuth } from "@/contexts/auth-context";
import { useBusiness } from "@/hooks/use-supabase-queries";
import { ChevronLeft } from "lucide-react";

export default function QuotationWorkspace({ initial, close, startEditing = false }: { initial: Record<string, unknown>; close: () => void; startEditing?: boolean }) {
  const { logoUrl, businessName } = useTheme();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data: business } = useBusiness(user?.businessId);
  const [fields, setFields] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(Object.entries(initial).map(([key, value]) => [key, String(value ?? "")])),
    destination: String(initial.destination ?? "").trim() || "South Africa",
  }));
  const [preview, setPreview] = useState(Boolean(initial.quoteId) && !startEditing);
  const [saved, setSaved] = useState(false);
  const [sent, setSent] = useState(false);
  const [charges, setCharges] = useState([{description:"Freight",quantity:1,rate:0},{description:"Origin handling",quantity:1,rate:0},{description:"Destination handling",quantity:1,rate:0}]);
  const [preparing, setPreparing] = useState(startEditing || Boolean(initial.quoteId));
  const [record, setRecord] = useState<{id:string;version:string;requestId:string;customerId:string|null;status:string}|null>(null);
  const [loading, setLoading] = useState(!!initial.quoteId);
  const [saving, setSaving] = useState(false);
  const [matches, setMatches] = useState<{ id: string; fullName: string; companyName?: string | null; email: string }[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  useEffect(()=>{if(!initial.quoteId)return;let cancelled=false;apiFetch<any>(`/api/quotes/${initial.quoteId}`).then(q=>{if(cancelled)return;setRecord(q);setSaved(true);setSent(q.status === "sent");if (!["draft", "changes_requested"].includes(q.status)) setPreview(true);setCharges(q.items.map((item:any)=>({description:item.description,quantity:Number(item.quantity),rate:Number(item.unitPrice)})));setFields(previous=>({...previous,...Object.fromEntries(Object.entries(q.shipmentDetails ?? {}).filter(([, value]) => typeof value === "string" && value.trim())),terms:q.terms || "",validUntil:q.validUntil?.slice(0,10) || ""}));}).catch(e=>{if(!cancelled)setError(e.message)}).finally(()=>{if(!cancelled)setLoading(false)});return()=>{cancelled=true}},[initial.quoteId]);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const canDelete = record && (user?.role === "owner" || user?.role === "admin")
    && ["draft", "sent", "rejected", "expired", "changes_requested", "accepted", "converted"].includes(record.status);

  async function deleteQuotation() {
    if (!record || !canDelete || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await apiFetch(`/api/quotes/${record.id}/archive`, { method: "POST" });
      await queryClient.invalidateQueries({ queryKey: ["quotes"] });
      close();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Could not delete quotation.");
    } finally {
      setDeleting(false);
    }
  }
  const canEdit = !sent && (!record || ["draft", "changes_requested"].includes(record.status));
  const persist = async () => {
      if(initial.quoteId && !record) throw new Error("Reload the saved quotation before editing.");
      if(!charges.length || charges.some(line=>!line.description.trim() || line.quantity<=0 || !Number.isFinite(line.rate))) throw new Error("Add valid charges with a description and positive quantity.");
      let requestId=record?.requestId || (initial.requestId ? String(initial.requestId) : undefined);
      const customerId = record ? record.customerId : String(initial.customerId || "") || null;
      const shipmentDetails = Object.fromEntries(
        ["companyName", "name", "email", "phone", "address", "origin", "destination", "transportMode", "cargoType", "weight", "dimensions", "cargoReadyDate", "incoterm", "serviceRequired", "loadType"].flatMap(key =>
          fields[key]?.trim() ? [[key, fields[key].trim()]] : [],
        ),
      );
      const body={requestId,customerId,shipmentDetails,currency:"ZAR",terms:fields.terms || "",items:charges.map(line=>({description:line.description,quantity:line.quantity,unitPrice:line.rate,category:"freight"})),...(record?{version:record.version}:{})};
      const persisted = await apiFetch<{id:string;version:string;requestId:string;customerId:string|null;reference:string;status:string;total:string}>(
        record ? `/api/quotes/${record.id}` : "/api/quotes",
        { method: record ? "PUT" : "POST", body },
      );
      setRecord(persisted);
      queryClient.setQueryData<{data: Array<{id:string}>}>(["quotes"], previous => ({
        data: [persisted, ...(previous?.data ?? []).filter(quote => quote.id !== persisted.id)],
      }));
      void queryClient.invalidateQueries({ queryKey: ["quotes"] });
      void queryClient.invalidateQueries({ queryKey: ["quote-requests"] });
      setSaved(true);
      return persisted;
  };

  async function submitQuotation(send: boolean, clientChoice?: string) {
    if (saving || !canEdit) return;
    setSaving(true);
    setSending(send);
    setError("");
    try {
      const persisted = saved && record ? record : await persist();
      if (send) {
        const result = await apiFetch<{ status?: string; validUntil?: string | null; review?: typeof matches }>(`/api/quotes/${persisted.id}/send`, {
          method: "POST", body: clientChoice ? { clientChoice } : undefined,
        });
        if (result.review) { setMatches(result.review); return; }
        if (result.validUntil) setFields(previous => ({ ...previous, validUntil: result.validUntil!.slice(0, 10) }));
        setMatches([]);
        setSent(true);
        setPreview(true);
        void queryClient.invalidateQueries({ queryKey: ["quotes"] });
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : send ? "Could not send quotation" : "Could not save quotation");
    } finally {
      setSaving(false);
      setSending(false);
    }
  }
  if(loading)return <div role="status" aria-label="Loading saved quotation" className="grid min-h-64 place-items-center"><LoaderCircle aria-hidden="true" className="size-7 text-muted-foreground motion-safe:animate-spin" /></div>;
  if (initial.quoteId && !record) return (
    <section className="space-y-3 p-6">
      <p role="alert">{error || "The saved quotation could not be loaded."}</p>
      <Button variant="outline" onClick={close}>Back to quotations</Button>
    </section>
  );
  const groups: Record<string, Record<string,string>> = {
    "Customer details": {companyName:"Company",name:"Contact person",email:"Email",phone:"Telephone"},
    "Routing & service": {origin:"Origin",destination:"Destination",transportMode:"Transport mode",serviceRequired:"Service required",cargoReadyDate:"Cargo ready date",incoterm:"Incoterm and named place"},
    "Cargo particulars": {cargoType:"Cargo description",weight:"Gross weight",dimensions:"Dimensions",volume:"Volume",packageCount:"Number of packages",loadType:"FCL / LCL"},
  };
  if (!preparing) return <section className="rounded-xl bg-muted/30 p-3 sm:p-6">
    <div className="sticky top-0 z-10 mb-6 flex flex-wrap items-center justify-between gap-3 bg-background/95 py-3 backdrop-blur"><Button variant="ghost" onClick={close} className="gap-1"><ChevronLeft className="h-4 w-4" />Quotations</Button><Button onClick={()=>setPreparing(true)} className="font-semibold">Prepare quotation</Button></div>
    <article className="mx-auto max-w-3xl rounded-sm bg-card p-5 shadow-sm sm:p-10">
      <header className="pb-6"><div className="mb-8 flex items-center gap-4">{logoUrl && <img src={logoUrl} alt={`${businessName || "Company"} logo`} className="max-h-16 max-w-48 object-contain" />}<span className="text-lg font-semibold">{businessName}</span></div><h2 className="text-2xl font-semibold">Request for Quotation</h2><p className="mt-2 text-sm text-muted-foreground">Received freight enquiry</p>{!!initial.subject && <p className="mt-4 font-medium">{String(initial.subject)}</p>}</header>
      {Object.entries(groups).map(([title,rows],index)=><section key={title} className="py-6"><h3 className="mb-4 text-sm font-semibold"><span className="mr-3 text-muted-foreground">0{index+1}</span>{title}</h3><dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">{Object.entries(rows).map(([key,label])=><div key={key}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-sm">{initial[key] ? String(initial[key]) : <span className="italic text-muted-foreground">Not supplied</span>}</dd></div>)}</dl></section>)}
      <section className="py-6"><h3 className="mb-3 text-sm font-semibold">Customer message / special instructions</h3><p className="whitespace-pre-wrap break-words text-sm leading-7">{String(initial.originalBody || initial.message || "No additional instructions supplied.")}</p></section>
      <footer className="border-t pt-5 text-xs text-muted-foreground">Request for pricing. Rates and commercial terms are prepared in the quotation.</footer>
    </article>
  </section>;
  const labels: Record<string,string> = { companyName: "Customer / billing party", email: "Quotation recipient email", name: "Contact name", phone: "Phone", origin: "Origin", destination: "Destination", cargoType: "Cargo description", weight: "Gross weight (kg)", dimensions: "Dimensions (cm)", transportMode: "Transport mode", incoterm: "Incoterm", cargoReadyDate: "Cargo ready date", validUntil: "Quotation valid until", currency: "Currency", freight: "Freight charge", originCharges: "Origin charges", destinationCharges: "Destination charges", terms: "Terms and exclusions" };
  const missing = ["name", "email", "origin", "destination", "cargoType", "transportMode", "terms"].filter(k => !fields[k]?.trim());
  function updateCharge(index: number, change: Partial<(typeof charges)[number]>) {
    setCharges(rows => rows.map((row, position) => position === index ? { ...row, ...change } : row));
    setSaved(false);
  }
  const total = charges.reduce((sum, line) => sum + line.quantity * line.rate, 0);
  const money = (amount: number) => amount.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const options: Record<string, string[]> = { transportMode: ["AIR", "SEA", "ROAD"], incoterm: ["EXW", "FCA", "CPT", "CIP", "DAP", "DPU", "DDP", "FAS", "FOB", "CFR", "CIF"] };
  return <section className="mx-auto max-w-4xl space-y-4">
    <div className="flex items-center justify-between gap-3"><Button variant="ghost" disabled={saving} onClick={() => { if (initial.quoteId || !initial.requestId || record) { close(); return; } setPreparing(false); setPreview(false); }} className="gap-1"><ChevronLeft className="h-4 w-4" />{initial.quoteId || !initial.requestId || record ? "Quotations" : "RFQ"}</Button><div className="flex items-center gap-2"><span className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">{sent ? "Sent" : !canEdit ? record?.status.replaceAll("_", " ") : preview ? "Preview" : "Draft"}</span>
      {canDelete && <Button type="button" variant="ghost" size="icon" className="text-destructive hover:text-destructive"
        disabled={saving} aria-label="Delete quotation" title="Delete quotation" onClick={() => { setDeleteError(""); setDeleteOpen(true); }}>
        <Trash2 aria-hidden="true" className="size-4" />
      </Button>}
    </div></div>
    {missing.length > 0 && !preview && <details className="rounded-xl bg-muted/50 px-4 py-3 text-sm"><summary className="cursor-pointer text-muted-foreground">{missing.length} details to complete</summary><p className="pt-2 text-xs leading-relaxed text-muted-foreground">{missing.map(k=>labels[k]).join(", ")}</p></details>}
    <article className="mx-auto max-w-4xl rounded-sm border border-border/60 bg-card p-4 shadow-md sm:p-9">
      <header className="mb-8 flex flex-wrap items-start justify-between gap-5 pb-2"><address className="min-w-0 space-y-2 not-italic">
          <div className="flex items-center gap-3">
            {logoUrl && <img src={logoUrl} alt="" className="max-h-14 max-w-28 shrink-0 object-contain" />}
            <p className="break-words font-semibold">{business?.name || businessName}</p>
          </div>
          <div className="space-y-1 break-words text-sm text-muted-foreground">
            {business?.location && <p>{business.location}</p>}
            {business?.phone && <p><a className="hover:underline" href={`tel:${business.phone.replace(/[^+\d]/g, "")}`}>{business.phone}</a></p>}
            {business?.support_email && <p><a className="hover:underline" href={`mailto:${business.support_email}`}>{business.support_email}</a></p>}
          </div>
        </address><div><h2 className="text-2xl font-semibold">Freight Quotation</h2><div className="mt-1"><FreightRoute origin={fields.origin} destination={fields.destination} mode={fields.transportMode} /></div></div></header>
      {Object.entries({"Prepared for": ["name","companyName","email","phone"], "Shipment & routing": ["origin","destination","transportMode","cargoType"], "Commercial details": (preview && fields.validUntil ? ["validUntil","incoterm"] : ["incoterm"])}).map(([heading,keys])=><section key={heading} className="mb-7"><h3 className="mb-3 text-sm font-semibold">{heading}</h3><table className="w-full table-fixed text-sm"><tbody>{keys.map(key=><tr key={key} className="border-b border-border/50"><th scope="row" className="w-2/5 py-2 pr-3 text-left text-xs font-medium text-muted-foreground"><label htmlFor={`quote-field-${key}`}>{labels[key]}</label></th><td className="py-1">{preview ? <p className="py-2">{fields[key] || "Not provided"}</p> : options[key] ? <select id={`quote-field-${key}`} className="block min-h-10 w-full bg-transparent px-2 focus-visible:outline focus-visible:outline-1" value={fields[key] || ""} onChange={e=>{setFields({...fields,[key]:e.target.value});setSaved(false)}}><option value="">Select {key === "transportMode" ? "mode" : "Incoterm"}</option>{fields[key] && !options[key].includes(fields[key]) && <option>{fields[key]}</option>}{options[key].map(option=><option key={option} value={option}>{({AIR:"Air freight",SEA:"Sea freight",ROAD:"Road freight"} as Record<string,string>)[option] || option}</option>)}</select> : <input id={`quote-field-${key}`} type={key === "validUntil" || key === "cargoReadyDate" ? "date" : "text"} className="block min-h-10 w-full bg-transparent px-2 py-1 focus-visible:outline focus-visible:outline-1" placeholder="Not supplied" value={fields[key] || ""} onChange={e=>{setFields({...fields,[key]:e.target.value});setSaved(false)}} />}</td></tr>)}</tbody></table></section>)}
      <section className="mb-7" aria-labelledby="freight-charges">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 id="freight-charges" className="text-sm font-semibold">Freight &amp; charges</h3>
          <span className="text-xs text-muted-foreground">ZAR</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[360px] border-collapse text-sm">
            <thead className="border-y bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-2 py-2 text-left font-semibold">Description</th>
                <th scope="col" className="w-16 px-2 py-2 text-right font-semibold">Qty</th>
                <th scope="col" className="w-24 px-2 py-2 text-right font-semibold">Unit rate</th>
                <th scope="col" className="w-24 px-2 py-2 text-right font-semibold">Amount</th>
                {!preview && <th scope="col" className="w-9"><span className="sr-only">Remove charge</span></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {charges.map((line, index) => <tr key={index} className="focus-within:bg-muted/40">
                <td className="px-2 py-1">{preview ? line.description : <input
                  aria-label={`Description for charge ${index + 1}`} placeholder="Charge description"
                  className="min-h-9 w-full bg-transparent focus-visible:outline focus-visible:outline-1"
                  value={line.description} onChange={event => updateCharge(index, { description: event.target.value })} />}</td>
                {(["quantity", "rate"] as const).map(key => <td key={key} className="px-2 py-1 text-right tabular-nums">
                  {preview ? key === "rate" ? money(line.rate) : line.quantity : <input
                    aria-label={`${key === "rate" ? "Unit rate" : "Quantity"} for charge ${index + 1}`}
                    type="number" min="0" step={key === "rate" ? "0.01" : "0.001"}
                    className="min-h-9 w-full min-w-12 bg-transparent text-right focus-visible:outline focus-visible:outline-1"
                    value={line[key]} onChange={event => updateCharge(index, { [key]: Math.max(0, Number(event.target.value)) })} />}
                </td>)}
                <td className="whitespace-nowrap px-2 py-2 text-right font-medium tabular-nums">{money(line.quantity * line.rate)}</td>
                {!preview && <td className="text-right"><Button type="button" variant="ghost" size="icon"
                  aria-label={`Remove charge ${index + 1}`} className="size-8 text-muted-foreground hover:text-destructive"
                  onClick={() => { setCharges(rows => rows.filter((_, row) => row !== index)); setSaved(false); }}>
                  <X aria-hidden="true" className="size-4" />
                </Button></td>}
              </tr>)}
              {!preview && <tr><td colSpan={5} className="px-2 py-1"><Button type="button" variant="ghost" size="sm"
                onClick={() => { setCharges(rows => [...rows, { description: "", quantity: 1, rate: 0 }]); setSaved(false); }}>
                <Plus aria-hidden="true" className="size-4" /> Add charge
              </Button></td></tr>}
            </tbody>
            <tfoot className="border-y-2 border-border bg-muted/50">
              <tr><th scope="row" colSpan={3} className="px-2 py-3 text-right font-semibold">Quotation total</th>
                <td className="whitespace-nowrap px-2 py-3 text-right font-bold tabular-nums">{money(total)}</td>
                {!preview && <td />}
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
      <label className="block text-sm font-semibold">Terms, exclusions & payment conditions{preview ? <p className="mt-2 whitespace-pre-wrap font-normal">{fields.terms || "Not provided"}</p> : <textarea rows={4} value={fields.terms || ""} onChange={e=>{setFields({...fields,terms:e.target.value});setSaved(false)}} placeholder="State rate validity, included services, exclusions and payment terms." className="mt-2 w-full border-b border-border bg-transparent py-2 text-sm font-normal outline-none focus:ring-2 focus:ring-zinc-300" />}</label>
    </article>

    <div className="sticky bottom-3 flex flex-wrap items-center justify-end gap-2 rounded-xl bg-background/95 p-3 shadow-sm backdrop-blur">
      {!canEdit ? (
        <Button onClick={close}>Back to quotations</Button>
      ) : <>
        <Button variant="ghost" disabled={saving} onClick={preview ? () => setPreview(false) : close}>{preview ? "Back to editing" : "Close"}</Button>
        <Button variant="outline" disabled={saving} onClick={() => void submitQuotation(false)}>{saving && !sending ? "Saving…" : "Save draft"}</Button>
        <Button className="bg-blue-700 text-white hover:bg-blue-800" disabled={saving} onClick={() => void submitQuotation(true)}>
          {sending && <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />}
          {sending ? "Sending…" : "Send quotation"}
        </Button>
      </>}
    </div>
    {sent ? <p role="status" className="text-sm">Quotation sent to the client.</p>
      : saved && canEdit && <p role="status" className="text-sm text-muted-foreground">Draft saved.</p>}
    <Dialog open={deleteOpen} onOpenChange={open => { if (!deleting) setDeleteOpen(open); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete quotation?</DialogTitle>
          <DialogDescription>The quotation moves to Archived and its shared client link stops working. Linked jobs and invoices are retained.</DialogDescription>
        </DialogHeader>
        {deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={deleting} onClick={() => setDeleteOpen(false)}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={deleting} onClick={() => void deleteQuotation()}>
            {deleting ? "Deleting…" : "Delete quotation"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={matches.length > 0} onOpenChange={open => { if (!open && !saving) setMatches([]); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Is this an existing client?</DialogTitle><DialogDescription>Choose the matching client, or send this as a new enquiry. The quotation goes to {fields.email}.</DialogDescription></DialogHeader>
        <div className="max-h-56 space-y-2 overflow-y-auto">
          {matches.map(client => <Button key={client.id} variant="outline" className="h-auto w-full flex-col items-start whitespace-normal text-left" disabled={saving} onClick={() => void submitQuotation(true, client.id)}>
            <span>{client.fullName}{client.companyName ? ` · ${client.companyName}` : ""}</span><span className="text-xs text-muted-foreground">{client.email}</span>
          </Button>)}
        </div>
        <Button disabled={saving} onClick={() => void submitQuotation(true, "new")}>Send as a new client enquiry</Button>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>;
}

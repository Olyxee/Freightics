import { Button } from "@/components/ui/button";
import { useState, useEffect } from "react";
import { apiFetch } from "@/lib/api";
import { useTheme } from "@/contexts/theme-context";
import { ChevronLeft } from "lucide-react";

export default function QuotationWorkspace({ initial, close, startEditing = false }: { initial: Record<string, unknown>; close: () => void; startEditing?: boolean }) {
  const { logoUrl, businessName } = useTheme();
  const [fields, setFields] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(initial).map(([k,v]) => [k,String(v ?? "")])));
  const [preview, setPreview] = useState(false);
  const [saved, setSaved] = useState(false);
  const [charges, setCharges] = useState([{description:"Freight",quantity:1,rate:0},{description:"Origin handling",quantity:1,rate:0},{description:"Destination handling",quantity:1,rate:0}]);
  const [preparing, setPreparing] = useState(startEditing);
  const [record, setRecord] = useState<{id:string;version:string;requestId:string;customerId:string}|null>(null);
  const [loading, setLoading] = useState(!!initial.quoteId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(()=>{if(!initial.quoteId)return;let cancelled=false;apiFetch<any>(`/api/quotes/${initial.quoteId}`).then(q=>{if(cancelled)return;setRecord(q);setCharges(q.items.map((item:any)=>({description:item.description,quantity:Number(item.quantity),rate:Number(item.unitPrice)})));setFields(previous=>({...previous,...q.shipmentDetails,terms:q.terms || "",validUntil:q.validUntil?.slice(0,10) || ""}));}).catch(e=>{if(!cancelled)setError(e.message)}).finally(()=>{if(!cancelled)setLoading(false)});return()=>{cancelled=true}},[initial.quoteId]);
  const save = async()=>{
    setSaving(true);setError("");setSaved(false);
    try {
      if(initial.quoteId && !record) throw new Error("Reload the saved quotation before editing.");
      if(!charges.length || charges.some(line=>!line.description.trim() || line.quantity<=0 || !Number.isFinite(line.rate))) throw new Error("Add valid charges with a description and positive quantity.");
      let requestId=record?.requestId || (initial.requestId ? String(initial.requestId) : undefined);
      const customerId=record?.customerId || String(initial.customerId || "");
      if(!customerId)throw new Error("Select a customer before saving.");
      const body={requestId,customerId,shipmentDetails:fields,currency:"ZAR",terms:fields.terms || "",validUntil:fields.validUntil || undefined,items:charges.map(line=>({description:line.description,quantity:line.quantity,unitPrice:line.rate,category:"freight"})),...(record?{version:record.version}:{})};
      const persisted=await apiFetch<any>(record?`/api/quotes/${record.id}`:"/api/quotes",{method:record?"PUT":"POST",body});setRecord(persisted);setSaved(true);
    }catch(e){setError(e instanceof Error?e.message:"Could not save quotation")}finally{setSaving(false)}
  };
  if(loading)return <div role="status" className="p-6">Loading saved quotation…</div>;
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
  const labels: Record<string,string> = { companyName: "Customer / billing party", email: "Quotation recipient email", origin: "Origin", destination: "Destination", cargoType: "Cargo description", weight: "Gross weight (kg)", dimensions: "Dimensions (cm)", transportMode: "Transport mode", incoterm: "Incoterm and named place", cargoReadyDate: "Cargo ready date", transitTime: "Estimated transit time", validUntil: "Quotation valid until", currency: "Currency", freight: "Freight charge", originCharges: "Origin charges", destinationCharges: "Destination charges", terms: "Terms and exclusions" };
  const missing = ["companyName", "email", "origin", "destination", "cargoType", "transportMode", "validUntil", "terms"].filter(k => !fields[k]?.trim());
  const total = charges.reduce((sum,line) => sum + line.quantity * line.rate, 0);
  return <section className="mx-auto max-w-4xl space-y-4">
    <div className="flex items-center justify-between gap-3"><Button variant="ghost" onClick={()=>{setPreparing(false);setPreview(false)}} className="gap-1"><ChevronLeft className="h-4 w-4" />RFQ</Button><span className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">{preview ? "Preview" : "Draft"}</span></div>
    {missing.length > 0 && !preview && <details className="rounded-xl bg-muted/50 px-4 py-3 text-sm"><summary className="cursor-pointer text-muted-foreground">{missing.length} details to complete</summary><p className="pt-2 text-xs leading-relaxed text-muted-foreground">{missing.map(k=>labels[k]).join(", ")}</p></details>}
    <article className="mx-auto max-w-4xl rounded-2xl bg-card p-5 shadow-sm sm:p-8">
      <header className="mb-8 flex flex-wrap items-start justify-between gap-5 pb-2"><div>{logoUrl && <img src={logoUrl} alt={`${businessName} logo`} className="mb-3 max-h-16 max-w-48 object-contain" />}<p className="font-semibold">{businessName}</p></div><div><h2 className="text-2xl font-semibold">Freight Quotation</h2><p className="text-sm text-muted-foreground">{fields.origin && fields.destination ? `${fields.origin} → ${fields.destination}` : "Shipment rates and services"}</p></div></header>
      {Object.entries({"Prepared for": ["companyName","email"], "Shipment & routing": ["origin","destination","transportMode","cargoType","weight","dimensions","incoterm","cargoReadyDate"], "Service & validity": ["transitTime","validUntil"]}).map(([heading,keys])=><section key={heading} className="mb-7"><h3 className="mb-3 text-sm font-semibold">{heading}</h3><div className="grid gap-x-5 gap-y-4 rounded-xl bg-muted/25 p-4 sm:grid-cols-2">{keys.map(key=><label key={key} className="text-sm"><span className="text-xs text-muted-foreground">{labels[key]}</span>{preview ? <p className="py-2">{fields[key] || "Not provided"}</p> : <input type={key === "validUntil" || key === "cargoReadyDate" ? "date" : "text"} className="mt-1 block min-h-10 w-full rounded-lg border-0 bg-background/80 px-3 py-2 outline-none transition-shadow focus:ring-2 focus:ring-zinc-300 dark:focus:ring-zinc-600" placeholder="Not supplied" value={fields[key] || ""} onChange={e=>{setFields({...fields,[key]:e.target.value});setSaved(false)}} />}</label>)}</div></section>)}
      <h3 className="mb-3 text-sm font-semibold">Freight & charges</h3><div className="overflow-x-auto"><table className="w-full min-w-[460px] text-sm"><thead className="bg-muted/40 text-left text-xs text-muted-foreground"><tr><th className="p-2">Charge description</th><th className="p-2">Quantity</th><th className="p-2">Unit rate</th><th className="p-2 text-right">Amount</th><th /></tr></thead><tbody>{charges.map((line,i)=><tr key={i} className="border-b border-border/30"><td className="p-2">{preview ? line.description : <input aria-label={`Charge ${i+1}`} className="w-full bg-transparent py-2" value={line.description} onChange={e=>{setCharges(charges.map((v,n)=>n===i?{...v,description:e.target.value}:v));setSaved(false)}} />}</td>{(["quantity","rate"] as const).map(key=><td key={key} className="p-2">{preview ? line[key] : <input aria-label={`${key} for ${line.description}`} type="number" min="0" step="0.01" className="w-24 bg-transparent py-2" value={line[key]} onChange={e=>{setCharges(charges.map((v,n)=>n===i?{...v,[key]:Math.max(0,Number(e.target.value))}:v));setSaved(false)}} />}</td>)}<td className="p-2 text-right tabular-nums">{(line.quantity*line.rate).toFixed(2)}</td><td>{!preview && <Button aria-label={`Remove ${line.description}`} onClick={()=>{setCharges(charges.filter((_,n)=>n!==i));setSaved(false)}} className="p-2 text-muted-foreground">×</Button>}</td></tr>)}</tbody></table></div>
      {!preview && <Button onClick={()=>{setCharges([...charges,{description:"",quantity:1,rate:0}]);setSaved(false)}} className="mt-3 text-sm font-medium text-foreground">+ Add charge</Button>}
      <p className="my-6 rounded-xl bg-muted/50 px-4 py-4 text-right text-xl font-semibold tracking-tight">Total ZAR {total.toFixed(2)}</p>
      <label className="block text-sm font-semibold">Terms, exclusions & payment conditions{preview ? <p className="mt-2 whitespace-pre-wrap font-normal">{fields.terms || "Not provided"}</p> : <textarea rows={4} value={fields.terms || ""} onChange={e=>{setFields({...fields,terms:e.target.value});setSaved(false)}} placeholder="State rate validity, included services, exclusions and payment terms." className="mt-2 w-full rounded-xl border-0 bg-muted/40 p-4 text-sm font-normal outline-none focus:ring-2 focus:ring-zinc-300" />}</label>
    </article>

    <div className="sticky bottom-3 flex flex-wrap items-center justify-end gap-2 rounded-2xl bg-background/95 p-3 shadow-sm backdrop-blur"><Button variant="outline" disabled={saving || loading} onClick={save}>{saving ? "Saving…" : "Save draft"}</Button><Button onClick={()=>setPreview(!preview)}>{preview ? "Edit quotation" : "Review & send"}</Button>{preview && <Button disabled aria-describedby="delivery-status">Send quotation</Button>}</div>
    {preview && <p id="delivery-status" className="text-sm text-muted-foreground">Send quotation will use Amazon SES. Delivery setup is pending; no email has been sent.</p>}
    {saved && <p role="status" className="text-sm">Quotation saved to your workspace.</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>;
}

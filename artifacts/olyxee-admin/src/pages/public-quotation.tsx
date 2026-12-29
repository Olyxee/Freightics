import { FreightRoute } from "@/components/freight-route";
import { useParams } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";

type Quotation = {
  reference: string; status: string; total: string; currency: string; terms: string | null; validUntil: string | null;
  business?: { name: string; logo?: string; location?: string; phone?: string; email?: string };
  details?: Record<string, string | undefined>;
  items: { description: string; quantity: string; unitPrice: string; amount: string }[];
};

const sections = {
  "Prepared for": { companyName: "Client / billing party", email: "Quotation recipient email" },
  "Shipment & routing": { origin: "Origin", destination: "Destination", transportMode: "Transport mode", cargoType: "Cargo description" },
  "Commercial details": { validUntil: "Quotation valid until", incoterm: "Incoterm" },
};
const modes: Record<string, string> = { AIR: "Air freight", SEA: "Sea freight", ROAD: "Road freight" };

export default function PublicQuotation() {
  const { id, token } = useParams<{ id: string; token: string }>();
  const path = `/api/public/quotes/${encodeURIComponent(id ?? "")}/${encodeURIComponent(token ?? "")}`;
  const quote = useQuery({ queryKey: ["public-quotation", id, token], queryFn: () => apiFetch<Quotation>(path), retry: false });
  const decision = useMutation({
    mutationFn: (value: "accepted" | "rejected") => apiFetch<{ status: string }>(`${path}/decision`, { method: "POST", body: { decision: value } }),
  });
  const q = quote.data;
  const status = decision.data?.status ?? q?.status;
  const details = { ...q?.details, validUntil: q?.validUntil?.slice(0, 10) } as Record<string, string | undefined>;
  const amount = (value: string) => Number(value).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return <main className="mx-auto max-w-4xl space-y-2 px-4 py-4 sm:space-y-5 sm:py-10">
    {quote.isPending && <p role="status">Loading quotation…</p>}
    {quote.isError && <p role="alert">This quotation could not be opened. Ask your freight forwarder for a current link.</p>}
    {q && <>
      <article className="rounded-sm border border-border/60 bg-card p-3 sm:p-9">
      <header className="mb-3 flex flex-wrap justify-between gap-2 sm:mb-8 sm:gap-5">
        {q.business && <address className="min-w-0 space-y-2 break-words text-sm not-italic text-muted-foreground">
          <div className="flex items-center gap-3 font-semibold text-foreground">{q.business.logo && <img src={q.business.logo} alt="" referrerPolicy="no-referrer" className="max-h-14 max-w-28 object-contain" />}{q.business.name}</div>
          {q.business.location && <p>{q.business.location}</p>}
          {q.business.phone && <p>{q.business.phone}</p>}
          {q.business.email && <p>{q.business.email}</p>}
        </address>}
        <div><h1 className="text-2xl font-semibold">Freight Quotation</h1><p className="text-sm text-muted-foreground">{q.reference}</p><div className="mt-1"><FreightRoute origin={details.origin} destination={details.destination} mode={details.transportMode} /></div></div>
      </header>
      {Object.entries(sections).map(([title, fields]) => (
        <section key={title} className="mb-3 sm:mb-7">
          <h2 className="mb-1 text-sm font-semibold sm:mb-3">{title}</h2>
          <table className="w-full table-fixed text-sm"><tbody>
            {Object.entries(fields).map(([key, label]) => (
              <tr key={key} className="border-b border-border/50">
                <th scope="row" className="w-2/5 py-0.5 pr-2 sm:py-2 text-left text-xs font-medium text-muted-foreground">{label}</th>
                <td className="break-words py-0.5 sm:py-2">{key === "transportMode" ? modes[details[key] ?? ""] ?? details[key] ?? "Not provided" : details[key] || "Not provided"}</td>
              </tr>
            ))}
          </tbody></table>
        </section>
      ))}
      <h2 className="mb-1 text-sm font-semibold sm:mb-3">Freight & charges</h2>
      <div className="min-w-0"><table className="w-full table-fixed break-words border-collapse text-sm [&_td]:p-1 [&_th]:p-1 sm:[&_td]:p-2 sm:[&_th]:p-2">
        <thead className="border-y bg-muted/50 text-xs text-muted-foreground"><tr><th className="w-2/5 text-left">Charge</th><th className="text-right">Qty</th><th className="text-right">Unit rate ({q.currency})</th><th className="text-right">Amount</th></tr></thead>
        <tbody>{q.items.map((item, i) => <tr key={i} className="border-b border-border/60 tabular-nums"><td>{item.description}</td><td className="text-right">{Number(item.quantity)}</td><td className="text-right">{amount(item.unitPrice)}</td><td className="text-right">{amount(item.amount)}</td></tr>)}</tbody>
        <tfoot className="border-y-2 border-border bg-muted/50"><tr><th colSpan={3} className="text-right">Quotation total ({q.currency})</th><td className="text-right font-bold">{amount(q.total)}</td></tr></tfoot>
      </table></div>
      {q.terms && <section className="mt-3 text-sm sm:mt-7"><h2 className="mb-2 font-semibold">Terms, exclusions & payment conditions</h2><p className="whitespace-pre-wrap break-words">{q.terms}</p></section>}
      </article>
      {status === "sent" ? <div className="sticky bottom-0 grid grid-cols-2 gap-2 bg-background py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:static sm:flex sm:flex-wrap">
        <Button className="min-w-0 px-1 text-xs bg-blue-700 text-white hover:bg-blue-800 sm:text-sm" disabled={decision.isPending} onClick={() => decision.mutate("accepted")}>{decision.isPending && decision.variables === "accepted" ? "Accepting…" : "Accept quotation"}</Button>
        <Button variant="outline" className="min-w-0 px-1 text-xs sm:text-sm border-red-300 text-red-700 hover:bg-red-50 hover:text-red-800 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950" disabled={decision.isPending} onClick={() => decision.mutate("rejected")}>{decision.isPending && decision.variables === "rejected" ? "Declining…" : "Decline quotation"}</Button>
      </div> : <p role="status">Quotation {status === "rejected" ? "declined" : status?.replaceAll("_", " ")}.</p>}
      {decision.isError && <p role="alert">{decision.error instanceof ApiError && decision.error.status === 409
        ? "This quotation has changed or is no longer open. Reload the page to see its current status."
        : "We couldn’t confirm your response. Try again or contact your freight forwarder."}</p>}
    </>}
  </main>;
}

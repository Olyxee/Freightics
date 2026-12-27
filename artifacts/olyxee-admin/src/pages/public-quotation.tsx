import { useParams } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";

type Quotation = {
  reference: string; status: string; total: string; currency: string; terms: string | null;
  items: { description: string; quantity: string; unitPrice: string; amount: string }[];
};

export default function PublicQuotation() {
  const { id, token } = useParams<{ id: string; token: string }>();
  const path = `/api/public/quotes/${encodeURIComponent(id ?? "")}/${encodeURIComponent(token ?? "")}`;
  const quote = useQuery({ queryKey: ["public-quotation", id, token], queryFn: () => apiFetch<Quotation>(path), retry: false });
  const decision = useMutation({
    mutationFn: (value: "accepted" | "rejected") => apiFetch<{ status: string }>(`${path}/decision`, { method: "POST", body: { decision: value } }),
  });
  const q = quote.data;
  const status = decision.data?.status ?? q?.status;
  return <main className="mx-auto max-w-2xl space-y-5 px-4 py-10">
    {quote.isPending && <p role="status">Loading quotation…</p>}
    {quote.isError && <p role="alert">This quotation could not be opened. Ask your freight forwarder for a current link.</p>}
    {q && <>
      <h1 className="text-2xl font-semibold">Freight quotation {q.reference}</h1>
      <div className="overflow-x-auto"><table className="w-full text-sm">
        <thead><tr className="border-b text-left"><th>Charge</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead>
        <tbody>{q.items.map((item, i) => <tr key={i} className="border-b"><td className="py-2">{item.description}</td><td>{item.quantity}</td><td>{item.unitPrice}</td><td>{item.amount}</td></tr>)}</tbody>
        <tfoot><tr><th colSpan={3} className="py-3 text-left">Total</th><td>{q.currency} {q.total}</td></tr></tfoot>
      </table></div>
      {q.terms && <p className="whitespace-pre-wrap text-sm">{q.terms}</p>}
      {status === "sent" ? <div className="flex flex-wrap gap-2">
        <Button disabled={decision.isPending} onClick={() => decision.mutate("accepted")}>Accept quotation</Button>
        <Button variant="outline" disabled={decision.isPending} onClick={() => decision.mutate("rejected")}>Decline quotation</Button>
      </div> : <p role="status">Quotation {status === "rejected" ? "declined" : status?.replaceAll("_", " ")}.</p>}
      {decision.isError && <p role="alert">Could not record your response. Reload the quotation and try again.</p>}
    </>}
  </main>;
}

import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { apiFetch } from "@/lib/api";

type Quote = { id: string; reference: string; status: string; currency: string; total: string; updatedAt: string; customerId: string };

export default function QuotesPage() {
  const quotes = useQuery({ queryKey: ["quotes"], queryFn: () => apiFetch<{ data: Quote[] }>("/api/quotes") });
  return <div className="mx-auto max-w-6xl space-y-6 p-6">
    <div><h1 className="text-2xl font-semibold">Quotations</h1><p className="mt-1 text-sm text-muted-foreground">Prepare and track customer freight quotations before they become jobs.</p></div>
    <div className="overflow-hidden rounded-xl border bg-card"><table className="w-full text-sm"><thead className="border-b bg-muted/30 text-left"><tr><th className="p-3">Reference</th><th className="p-3">Status</th><th className="p-3">Value</th><th className="p-3">Last activity</th></tr></thead><tbody>{quotes.data?.data.map((q) => <tr key={q.id} className="border-b last:border-0"><td className="p-3 font-medium">{q.reference}</td><td className="p-3 capitalize">{q.status.replaceAll("_", " ")}</td><td className="p-3">{q.currency} {q.total}</td><td className="p-3 text-muted-foreground">{new Date(q.updatedAt).toLocaleString()}</td></tr>)}{!quotes.isLoading && !quotes.data?.data.length ? <tr><td className="p-8 text-center text-muted-foreground" colSpan={4}>No quotations yet.</td></tr> : null}</tbody></table></div>
  </div>;
}

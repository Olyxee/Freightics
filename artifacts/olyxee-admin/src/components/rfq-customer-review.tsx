import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, FileText, LoaderCircle, TriangleAlert, UserRound } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { CustomerSearch } from "./customer-search";
import { Button } from "./ui/button";
import { Skeleton } from "./ui/skeleton";
import { useAuth } from "@/contexts/auth-context";
import { CreateCustomerDialog } from "@/pages/customers";

type Customer = { id: string; fullName: string; companyName?: string | null; email: string };
type Match = { customer: Customer; matchedFields: string[]; conflicts: string[] };
const fields = { name: "Name", companyName: "Company", email: "Email", phone: "Phone" };
const fieldName = (key: string) => fields[key as keyof typeof fields] ?? key;

export function RfqCustomerReview({ id, onLinked }: { id: string; onLinked: (customer: Customer) => void }) {
  const { user } = useAuth();
  const permitted = user?.role === "owner" || user?.role === "admin";
  const [selection, setSelection] = useState<Customer | null>(null);
  const result = useQuery({
    queryKey: ["rfq-customer-matches", user?.businessId, id],
    queryFn: () => apiFetch<{ attachments?: { name: string }[]; originalBody?: string | null; incoming: Record<string, unknown>; matches: Match[] }>(
      `/api/quotes/requests/${encodeURIComponent(id)}/customer-matches`,
    ),
  });
  const matches = result.data?.matches ?? [];
  const suggested = result.data?.incoming.forwarded !== true && matches.length === 1 && !matches[0].conflicts.length
    && matches[0].matchedFields.some(field => field === "email" || field === "phone") ? matches[0].customer : null;
  const candidate = selection ?? suggested;
  const match = matches.find(item => item.customer.id === candidate?.id);
  const link = useMutation({
    mutationFn: async (customer: Customer) => {
      await apiFetch(`/api/quotes/requests/${encodeURIComponent(id)}/customer`, {
        method: "POST", body: { customerId: customer.id, confirmed: true },
      });
      return customer;
    },
    onSuccess: onLinked,
  });
  const incoming = Object.entries(fields).flatMap(([key, label]) =>
    result.data?.incoming[key] ? [{ label, value: String(result.data.incoming[key]) }] : [],
  );

  return <section className="max-w-3xl space-y-5 py-2">
    <header className="flex items-start gap-3">
      <UserRound aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-blue-700 dark:text-blue-300" />
      <div><h3 className="font-semibold">Who is this quotation for?</h3><p className="text-sm text-muted-foreground">Choose a client to prepare their quotation.</p></div>
    </header>

    {result.isPending ? <Skeleton aria-label="Checking for client matches" className="h-16 w-full" />
      : result.isError ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">Couldn’t check for matches. <Button size="sm" variant="outline" onClick={() => result.refetch()}>Try again</Button></div>
      : <fieldset disabled={link.isPending} className="min-w-0 space-y-3">
        {result.data.incoming.forwarded === true && <p className="flex items-center gap-2 text-sm text-amber-900 dark:text-amber-200"><TriangleAlert className="size-4 shrink-0" />Forwarded enquiry. Check the original message before choosing a client.</p>}
        {matches.length ? <div className="space-y-2">
          <p className="text-xs font-semibold text-muted-foreground">{suggested ? "Suggested client" : "Possible matches"}</p>
          {matches.map(({ customer, conflicts }) => <button key={customer.id} type="button" disabled={!permitted} aria-pressed={candidate?.id === customer.id}
            onClick={() => { link.reset(); setSelection(customer); }}
            className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/40 aria-pressed:bg-blue-500/10">
            <span className="min-w-0 break-words"><strong className="block">{customer.companyName || customer.fullName}</strong><span className="text-muted-foreground">{customer.email}</span>
              {!!conflicts.length && <span className="block text-xs text-amber-800 dark:text-amber-300">Check {conflicts.map(fieldName).join(", ")}</span>}
            </span>
            {candidate?.id === customer.id && <Check aria-hidden="true" className="size-4 shrink-0 text-blue-700 dark:text-blue-300" />}
          </button>)}
        </div> : <p className="text-sm text-muted-foreground">No matching client found.</p>}

        {permitted && <details open={!matches.length || undefined} className="space-y-3">
          <summary className="cursor-pointer text-sm font-medium">{matches.length ? "Choose a different client" : "Find or add a client"}</summary>
          <div className="space-y-3">
            <CustomerSearch onSelect={customer => { link.reset(); setSelection(customer); }} />
            {user?.businessId && <CreateCustomerDialog key={id} businessId={user.businessId} prefill={result.data.incoming} onSuccess={() => result.refetch()} onCreated={setSelection} />}
          </div>
        </details>}
      </fieldset>}

    {incoming.length > 0 && <details className="text-sm" open={Boolean(match?.conflicts.length) || undefined}>
      <summary className="cursor-pointer font-medium">Details from the enquiry</summary>
      <dl className="mt-2 grid gap-2 sm:grid-cols-2">{incoming.map(({ label, value }) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words">{value}</dd></div>)}</dl>
    </details>}
    {(result.data?.originalBody || Boolean(result.data?.attachments?.length)) && <details className="text-sm">
      <summary className="cursor-pointer font-medium">Original message and files</summary>
      {result.data?.originalBody && <p className="mt-2 whitespace-pre-wrap break-words">{result.data.originalBody}</p>}
      {result.data?.attachments?.map((file, index) => <a key={index} className="mt-2 flex items-center gap-2 underline" href={`/api/quotes/requests/${encodeURIComponent(id)}/attachments/${index}`}><FileText aria-hidden="true" className="size-4" />{file.name}</a>)}
    </details>}
    {!permitted ? <p className="text-sm text-muted-foreground">Ask a workspace admin to link this enquiry to a client.</p>
      : <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <p className="min-w-0 break-words text-sm text-muted-foreground">{candidate ? <>Link to <strong className="text-foreground">{candidate.companyName || candidate.fullName}</strong></> : "Select a client to continue."}</p>
        <Button disabled={!candidate || link.isPending} aria-busy={link.isPending} onClick={() => { if (candidate) link.mutate(candidate); }} className="bg-blue-700 text-white hover:bg-blue-800">
          {link.isPending ? (
            <span role="status" className="inline-flex items-center gap-2"><LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />Linking client…</span>
          ) : (
            <>Link and prepare quotation<ArrowRight aria-hidden="true" className="size-4" /></>
          )}
        </Button>
      </div>}
    {link.error && <p role="alert" className="text-sm text-destructive">{link.error.message}</p>}
  </section>;
}

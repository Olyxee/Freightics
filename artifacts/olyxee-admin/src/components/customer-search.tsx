import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

type Customer = {
  id: string;
  fullName: string;
  companyName?: string | null;
  email: string;
  phone?: string | null;
  address?: string | null;
};
export function CustomerSearch({
  onSelect,
  showRecent = false,
}: {
  onSelect: (customer: Customer) => void;
  showRecent?: boolean;
}) {
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(showRecent);
  const [active, setActive] = useState(-1);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const result = useQuery({
    queryKey: ["customer-picker", search],
    queryFn: () =>
      apiFetch<{ data: Customer[]; total: number }>("/api/customers", {
        query: { search: search || undefined, limit: 10, sort: "newest" },
      }),
    enabled: open && (search.length >= 2 || (showRecent && !search)),
  });
  const current = text.trim() === search;
  const rows = current ? result.data?.data || [] : [];
  return (
    <div className="relative">
      <Input
        autoFocus
        role="combobox"
        aria-label="Customer"
        aria-expanded={open}
        aria-controls="customer-options"
        aria-autocomplete="list"
        aria-activedescendant={
          active >= 0 && rows[active] ? `customer-option-${active}` : undefined
        }
        placeholder="Type a customer, company or email…"
        value={text}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, rows.length - 1));
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(0, i - 1));
          }
          if (e.key === "Enter" && open && rows[active]) {
            e.preventDefault();
            onSelect(rows[active]);
          }
          if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open && (
        <div className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-xl bg-popover p-1 shadow-lg ring-1 ring-border/40">
          <div
            id="customer-options"
            role="listbox"
            aria-label="Matching customers"
            className="max-h-64 overflow-y-auto"
          >
            {text.trim().length >= 2 && (!current || result.isFetching) && <div aria-hidden="true" className="space-y-4 p-3">{[0,1,2].map(i=><div key={i} className="space-y-2"><Skeleton className="h-4 w-40"/><Skeleton className="h-3 w-56 max-w-full"/></div>)}</div>}
            {showRecent && !text.trim() && <p className="px-3 py-2 text-xs font-medium text-muted-foreground">Recent customers</p>}
            {!result.isFetching && rows.map((customer, i) => (
              <div
                key={customer.id}
                id={`customer-option-${i}`}
                role="option"
                aria-selected={active === i}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => onSelect(customer)}
                className={`cursor-pointer rounded-lg px-3 py-2.5 text-sm ${active === i ? "bg-muted" : ""}`}
              >
                <p className="font-medium">
                  {customer.companyName || customer.fullName}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {customer.fullName} · {customer.email}
                </p>
              </div>
            ))}
          </div>
          <div
            role="status"
            className="px-3 py-2 text-xs text-muted-foreground"
          >
            {showRecent && !text.trim()
              ? !current || result.isFetching ? "Loading recent customers…" : result.isError ? "Could not load customers." : rows.length ? "Type to search all customers." : "No customers yet."
              : text.trim().length < 2
              ? "Type at least 2 characters to find a customer."
              : !current || result.isFetching
                ? "Searching…"
                : result.isError
                  ? "Search unavailable. Please try again."
                  : !rows.length
                    ? "No matching customers."
                    : (result.data?.total || 0) > 10
                      ? "Showing 10 matches. Keep typing to narrow your search."
                      : `${rows.length} matching customers`}
          </div>
        </div>
      )}
    </div>
  );
}

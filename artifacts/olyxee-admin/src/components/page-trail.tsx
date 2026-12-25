import { Link, useLocation } from "wouter";
import { ChevronLeft } from "lucide-react";

const sections: Record<string, { label: string; href: string }> = {
  dashboard: { label: "Dashboard", href: "/dashboard" },
  orders: { label: "Shipments", href: "/orders" },
  quotes: { label: "Quotations", href: "/quotes" },
  customers: { label: "Customers", href: "/customers" },
  finance: { label: "Finance", href: "/finance" },
  invoices: { label: "Invoices", href: "/finance" },
  settings: { label: "Settings", href: "/settings" },
  calls: { label: "Calls", href: "/calls" },
};

export function PageTrail() {
  const [location] = useLocation();
  const parts = location.split(/[?#]/)[0].split("/").filter(Boolean);
  const section = sections[parts[0]];
  if (!section) return null;
  const detail = parts.length > 1;
  if (parts[0] === "orders" && detail) return null;
  const current = parts[1] === "new" ? "Create" : parts[1] === "edit" || parts[2] === "edit" ? "Edit" : "Details";
  return <div className="mb-4 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
    {detail && <Link href={section.href} aria-label={`Back to ${section.label}`} className="inline-flex min-h-10 items-center gap-0.5 rounded-lg pr-3 text-sm font-medium text-primary transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ChevronLeft aria-hidden="true" className="h-6 w-6" />{section.label}</Link>}
    <nav aria-label="Breadcrumb" className="min-w-0 text-xs text-muted-foreground">
      <ol className="flex flex-wrap items-center gap-2">
        <li><Link href="/dashboard" className="rounded hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Main</Link></li>
        <li aria-hidden="true">/</li>
        <li>{detail ? <Link href={section.href} className="hover:text-foreground">{section.label}</Link> : <span aria-current="page" className="text-foreground">{section.label}</span>}</li>
        {detail && <><li aria-hidden="true">/</li><li aria-current="page" className="text-foreground">{current}</li></>}
      </ol>
    </nav>
  </div>;
}

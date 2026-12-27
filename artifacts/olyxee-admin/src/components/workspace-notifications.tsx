import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bell, FileText, ReceiptText, Sparkles } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/auth-context";
import { apiFetch } from "@/lib/api";

const release = {
  id: "dashboard-month-comparisons",
  title: "New dashboard comparisons",
  detail: "Compare this month with last month and explore your air and sea shipment mix.",
  href: "/dashboard",
  icon: Sparkles,
};

export function useWorkspaceNotifications() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const storageKey = `freightics:notifications:${user?.businessId}:${user?.id}`;
  function readSeen() {
    try {
      return new Set<string>(JSON.parse(localStorage.getItem(storageKey) ?? "[]"));
    } catch {
      return new Set<string>();
    }
  }
  const [readState, setReadState] = useState(() => ({ key: storageKey, ids: readSeen() }));
  const seen = readState.key === storageKey ? readState.ids : readSeen();
  const query = useQuery({
    queryKey: ["workspace-notifications", user?.businessId],
    enabled: !!user?.businessId,
    refetchInterval: 60_000,
    queryFn: async () => {
      const [requests, accepted, invoices] = await Promise.all([
        apiFetch<{ data: { id: string; source: string; subject?: string; createdAt: string }[] }>("/api/quotes/requests"),
        apiFetch<{ data: { id: string; reference: string; acceptedAt?: string }[] }>("/api/quotes", { query: { status: "accepted" } }),
        apiFetch<{ data: { id: string; invoiceNumber: string; status: string; paidAt?: string }[] }>("/api/invoices"),
      ]);
      return [
        ...requests.data.filter(item => item.source !== "manual").map(item => ({
          id: `rfq:${item.id}`, title: "New RFQ received", detail: item.subject || "Freight enquiry",
          href: "/quotes", icon: FileText, date: item.createdAt,
        })),
        ...accepted.data.filter(item => item.acceptedAt).map(item => ({
          id: `accepted:${item.id}`, title: "Quotation accepted", detail: item.reference,
          href: "/quotes", icon: FileText, date: item.acceptedAt!,
        })),
        ...invoices.data.filter(item => item.status === "paid" && item.paidAt).map(item => ({
          id: `paid:${item.id}`, title: "Invoice payment confirmed", detail: item.invoiceNumber,
          href: `/invoices/${item.id}`, icon: ReceiptText, date: item.paidAt!,
        })),
      ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 20);
    },
  });
  const items = [release, ...(query.data ?? [])];
  const unread = items.filter(item => !seen.has(item.id)).length;
  function markRead(ids: string[]) {
    const next = new Set([...seen, ...ids]);
    setReadState({ key: storageKey, ids: next });
    try { localStorage.setItem(storageKey, JSON.stringify([...next].slice(-200))); } catch { /* Keep session state. */ }
  }

  return {
    bell: (
      <Button variant="ghost" size="icon" className="relative h-9 w-9 rounded-full bg-muted/60 hover:bg-muted"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-haspopup="dialog" title="Notifications" onClick={() => setOpen(true)}>
        <Bell className="size-[17px]" aria-hidden="true" />
        {unread > 0 && <span aria-hidden="true" className="absolute -right-1 -top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-red-600 px-1 text-[10px] font-semibold tabular-nums text-white ring-2 ring-background">{unread}</span>}
      </Button>
    ),
    panel: (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined} className="max-h-[85dvh] w-[calc(100%-1.5rem)] max-w-md gap-3 overflow-y-auto rounded-3xl p-4">
          <div className="flex items-center justify-between gap-2 pr-7">
            <DialogTitle className="text-xl tracking-tight">Notifications</DialogTitle>
            <Button size="sm" variant="ghost" disabled={!unread} onClick={() => markRead(items.map(item => item.id))}>Mark all as read</Button>
          </div>
          {query.isError && <p role="alert" className="text-sm text-muted-foreground">Workspace notifications could not be loaded.</p>}
          <ul className="space-y-1.5">
            {items.map(({ id, title, detail, href, icon: Icon }) => (
              <li key={id}>
                <Link href={href} onClick={() => { markRead([id]); setOpen(false); }}
                  className="flex items-center gap-3 rounded-2xl bg-muted/45 p-3 transition-colors hover:bg-muted">
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background shadow-sm"><Icon className="size-4" aria-hidden="true" /></span>
                  <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{title}</span><span className="block break-words text-xs text-muted-foreground">{detail}</span></span>
                  {!seen.has(id) && <span className="size-2 shrink-0 rounded-full bg-blue-500"><span className="sr-only">Unread</span></span>}
                </Link>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    ),
  };
}

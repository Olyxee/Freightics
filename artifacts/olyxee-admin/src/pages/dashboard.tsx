import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { useDashboardStats } from "@/hooks/use-supabase-queries";
import { useAuth } from "@/contexts/auth-context";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Package, Plus } from "lucide-react";
import { Legend, Line, LineChart } from "recharts";
import { Area, AreaChart, Bar, BarChart, Cell, Pie, PieChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

function StatCard({ label, value, helper, href }: {
  label: string;
  value: number;
  helper: string;
  href: string;
}) {
  return (
    <Card className="rounded-md border border-border bg-card shadow-sm">
      <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-1 space-y-0 p-4 pb-2">
        <CardTitle className="text-sm">{label}</CardTitle>
        <Link href={href} className="text-xs text-primary hover:underline">View details</Link>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        <p className="text-2xl font-semibold tabular-nums tracking-tight">{value.toLocaleString("en-ZA")}</p>
        <p className="mt-1 text-xs text-muted-foreground">{helper}</p>
      </CardContent>
    </Card>
  );
}

function QuotationsChart({ businessId }: { businessId?: string | null }) {
  const requests = useQuery({
    queryKey: ["quote-requests", "dashboard", businessId],
    queryFn: () => apiFetch<{ data: { source: string; createdAt: string }[] }>("/api/quotes/requests"),
    enabled: !!businessId,
  });

  const days = new Map<string, { day: string; website: number; manual: number }>();
  for (let offset = 29; offset >= 0; offset--) {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - offset);
    const day = date.toISOString().slice(0, 10);
    days.set(day, { day, website: 0, manual: 0 });
  }
  for (const request of requests.data?.data ?? []) {
    const entry = days.get(request.createdAt?.slice(0, 10));
    if (entry && (request.source === "website" || request.source === "manual")) entry[request.source]++;
  }
  const series = [...days.values()];
  const total = series.reduce((sum, day) => sum + day.website + day.manual, 0);

  return (
    <Card className="min-w-0 rounded-md border bg-card shadow-sm">
      <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 space-y-0 p-4 pb-2">
        <CardTitle className="text-sm">Quotations by source</CardTitle>
        <Link href="/quotes" className="text-xs text-primary hover:underline">View quotations</Link>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        {requests.isPending ? <Skeleton className="h-48 w-full" /> : requests.isError ? (
          <p role="alert" className="text-sm text-muted-foreground">Could not load quotation activity.</p>
        ) : (
          <>
            <p className="text-2xl font-semibold tabular-nums">{total}</p>
            <p className="mb-2 text-xs text-muted-foreground">RFQs logged in the last 30 days</p>
            <div className="h-48" role="img" aria-label="Daily website and manually entered RFQs over the last 30 days">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={series}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" opacity={0.25} />
                  <XAxis dataKey="day" tickFormatter={day => String(day).slice(5)} minTickGap={18} tick={{ fontSize: 10 }} />
                  <YAxis allowDecimals={false} width={24} tick={{ fontSize: 10 }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Line dataKey="website" name="Website" stroke="#8055c5" strokeWidth={2} dot={false} />
                  <Line dataKey="manual" name="Manual" stroke="#238b87" strokeWidth={2} dot={false} strokeDasharray="4 2" />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RankedCard({ title, rows }: { title: string; rows: { label: string; value: string }[] }) {
  return <Card className="rounded-md border">
    <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
    <CardContent className="px-4 pb-4">
      {rows.length ? <dl className="divide-y text-sm">{rows.map((row, index) => (
        <div key={index} className="flex justify-between gap-3 py-2"><dt>{row.label}</dt><dd className="shrink-0 tabular-nums">{row.value}</dd></div>
      ))}</dl> : <p className="text-sm text-muted-foreground">No data yet.</p>}
    </CardContent>
  </Card>;
}

export default function DashboardPage() {
  const { user } = useAuth();
  const { data: summary, isLoading: loadingSummary, isError } = useDashboardStats(user?.businessId);
  const cargoProfit = summary?.cargoProfitBreakdown ?? [];
  const money = (value: number) => new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR", maximumFractionDigits: 0 }).format(value);

  const months = summary?.revenueByMonth ?? [];
  const last = months.at(-2)?.amount ?? 0;
  const change = last > 0 ? ((months.at(-1)?.amount ?? 0) - last) / last * 100 : null;
  const modes = [{ name: "Air", value: summary?.airOrders ?? 0, color: "#7563b8" }, { name: "Sea", value: summary?.seaOrders ?? 0, color: "#40a5a2" }];
  return (
    <div className="space-y-4 rounded-xl bg-muted/35 p-3 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard overview</h1>
        </div>
        <Button asChild size="icon" className="rounded-xl"><Link href="/orders" aria-label="New order" title="New order"><Plus className="h-4 w-4" aria-hidden="true" /></Link></Button>
      </div>

      {loadingSummary ? (
        <div className="grid gap-3 md:grid-cols-3">
          {[0, 1, 2].map(column => (
            <div key={column} className="space-y-3">
              <Skeleton className="h-64 rounded-md" />
              <Skeleton className="h-28 rounded-md" />
            </div>
          ))}
        </div>
      ) : summary ? (
        <div className="grid items-start gap-3 md:grid-cols-2 lg:grid-cols-3">
          <section aria-label="Revenue and billing" className="min-w-0 space-y-3">
          <Card className="min-w-0 rounded-md border border-border bg-card shadow-sm">
            <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-2"><div><CardTitle className="text-base">Paid revenue</CardTitle>{change !== null && <p className={change < 0 ? "text-sm text-red-600" : "text-sm text-emerald-600"}>{change < 0 ? "↓" : change > 0 ? "↑" : "–"} {Math.abs(change).toFixed(1)}% vs previous month</p>}<p className="mt-1 text-xs text-muted-foreground">Confirmed invoices · last 6 months</p></div><div className="text-right"><p className="text-xl font-bold">{money(summary.paidRevenue)}</p>{summary.topCustomer && <Link href={`/customers/${summary.topCustomer.id}`} className="mt-1 flex items-center justify-end gap-1 text-[11px] text-muted-foreground hover:text-foreground">{summary.topCustomer.companyName || summary.topCustomer.name}</Link>}</div></CardHeader>
            <CardContent><div className="h-48"><ResponsiveContainer width="100%" height="100%"><AreaChart data={summary.revenueByMonth} margin={{ left: 0, right: 8, top: 12 }}><defs><linearGradient id="revenueFill" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.22}/><stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0}/></linearGradient></defs><CartesianGrid vertical={false} strokeDasharray="3 3" opacity={0.2} /><XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fontSize: 11 }} /><YAxis axisLine={false} tickLine={false} tick={{ fontSize: 11 }} tickFormatter={(value) => value >= 1000 ? `${Math.round(value / 1000)}k` : String(value)} width={34} /><Tooltip formatter={(value) => [money(Number(value)), "Paid revenue"]} /><Area type="monotone" dataKey="amount" stroke="hsl(var(--primary))" strokeWidth={2.5} fill="url(#revenueFill)" /></AreaChart></ResponsiveContainer></div></CardContent>
          </Card>
            <RankedCard title="Top clients by paid revenue" rows={summary.topClients.map(client => ({ label: client.name, value: money(client.amount) }))} />
            <StatCard label="Unpaid invoices" value={summary.unpaidInvoices} helper="Awaiting payment confirmation" href="/finance" />
          </section>
          <section aria-label="Jobs and cargo" className="min-w-0 space-y-3">
          <Card className="min-w-0 rounded-md border border-border bg-card shadow-sm">
            <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-2"><div><CardTitle className="text-base">Profit by cargo</CardTitle><p className="mt-1 text-xs text-muted-foreground">Paid revenue minus recorded job costs</p></div>{cargoProfit[0]?<div className="text-right"><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Top contributor</p><p className="mt-1 max-w-28 truncate text-sm font-semibold">{cargoProfit[0].name}</p></div>:null}</CardHeader>
            <CardContent>
              {cargoProfit.length ? <div className="h-48"><ResponsiveContainer width="100%" height="100%"><BarChart data={cargoProfit} layout="vertical" margin={{ left: 8, right: 12 }}><CartesianGrid horizontal={false} strokeDasharray="3 3" opacity={0.2} /><XAxis type="number" axisLine={false} tickLine={false} tickFormatter={(value)=>value>=1000?`${Math.round(value/1000)}k`:String(value)} /><YAxis dataKey="name" type="category" width={90} axisLine={false} tickLine={false} tick={{ fontSize: 11 }} /><Tooltip cursor={{ fill: "hsl(var(--muted))", opacity: 0.35 }} formatter={(value,name)=>[money(Number(value)),name==="profit"?"Profit":String(name)]} /><Bar dataKey="profit" name="Profit" fill="hsl(var(--primary))" radius={[0, 6, 6, 0]} maxBarSize={28} /></BarChart></ResponsiveContainer></div> : <div className="flex h-48 items-center justify-center text-center"><div><Package className="mx-auto h-8 w-8 text-muted-foreground/30" /><p className="mt-3 text-sm font-medium">Profit insight needs paid jobs</p><p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">Confirm invoice payments and record job costs to compare cargo profitability.</p></div></div>}
            </CardContent>
          </Card>
            <RankedCard title="Top cargo types by jobs" rows={summary.productBreakdown.map(product => ({ label: product.name, value: String(product.orderCount) }))} />
          </section>
          <section aria-label="Quotations and customers" className="min-w-0 space-y-3">
            <Card className="rounded-md border">
              <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">Transport modes</CardTitle></CardHeader>
              <CardContent>
                {modes.some(mode => mode.value > 0) && <div className="h-36"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={modes} dataKey="value" nameKey="name" innerRadius={36} outerRadius={60}>{modes.map(mode => <Cell key={mode.name} fill={mode.color} />)}</Pie><Tooltip /></PieChart></ResponsiveContainer></div>}
                <ul className="space-y-2 text-sm">{modes.map(mode => <li key={mode.name} className="flex justify-between"><span><span aria-hidden="true" className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: mode.color }} />{mode.name}</span><span>{mode.value}</span></li>)}</ul>
              </CardContent>
            </Card>
            <QuotationsChart businessId={user?.businessId} />
          </section>
        </div>
      ) : isError ? <p role="alert">Could not load dashboard metrics.</p> : null}
    </div>
  );
}

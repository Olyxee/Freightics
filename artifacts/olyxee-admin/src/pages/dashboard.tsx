import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { useDashboardStats } from "@/hooks/use-supabase-queries";
import { useAuth } from "@/contexts/auth-context";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Plus, UserRound } from "lucide-react";
import { CreateOrderDialog } from "./orders";
import { Cell, Legend, Line, LineChart, Pie, PieChart } from "recharts";
import { useState } from "react";
import { CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const metricsGrid = "grid auto-rows-fr grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 [&>*]:min-w-0";
const activityGrid = "grid gap-2.5 sm:col-span-2 sm:grid-cols-2 lg:col-span-3";

function GraphSkeleton() {
  return (
    <div aria-hidden="true" className="flex h-36 flex-col gap-2">
      <div className="flex flex-1 flex-col justify-between border-b border-l border-border/60 pl-2 pt-2">
        {[0, 1, 2, 3].map(line => <div key={line} className="border-t border-dashed border-border/60" />)}
      </div>
      <div className="flex justify-between pl-3">
        {[0, 1, 2, 3].map(tick => <Skeleton key={tick} className="h-1.5 w-4" />)}
      </div>
      <div className="flex justify-end gap-3"><Skeleton className="h-2 w-14" /><Skeleton className="h-2 w-14" /></div>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <section className={metricsGrid} role="status" aria-label="Loading dashboard metrics">
      {["revenue", "cargo", "quotations"].map(card => (
        <Card key={card} aria-hidden="true" className="rounded border-border/70">
          <CardHeader className="space-y-2 p-3 pb-2">
            <div className="flex justify-between gap-2"><Skeleton className="h-4 w-28" /><Skeleton className="h-3 w-16" /></div>
            {card !== "cargo" && <Skeleton className="h-7 w-20" />}
            <Skeleton className="h-3 w-36" />
          </CardHeader>
          <CardContent className="px-3 pb-3"><GraphSkeleton /></CardContent>
        </Card>
      ))}
      {[5, 5, 2].map((count, index) => (
        <Card key={index} aria-hidden="true" className="rounded border-border/70">
          <CardHeader className="space-y-2 p-4 pb-2"><Skeleton className="h-4 w-32" />{count > 2 && <Skeleton className="h-3 w-40" />}</CardHeader>
          <CardContent className="px-3 pb-3">
            {count === 2 && <Skeleton className="mx-auto mb-3 h-28 w-28 rounded-full border-[16px] border-muted bg-transparent" />}
            {Array.from({ length: count }, (_, row) => (
              <div key={row} className="grid grid-cols-[minmax(0,1fr)_2rem_3rem] gap-2 border-b border-border/40 py-1.5 last:border-0">
                <Skeleton className="h-3 w-3/4 max-w-24" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-3/4 justify-self-end" />
              </div>
            ))}
          </CardContent>
        </Card>
      ))}
      <div className={activityGrid} aria-hidden="true">
        {[0, 1].map(card => (
          <Card key={card} className="rounded border-border/70">
            <CardHeader className="flex flex-row justify-between gap-2 space-y-0 p-3"><Skeleton className="h-4 w-28" /><Skeleton className="h-3 w-16" /></CardHeader>
            <CardContent className="px-3 pb-3"><Skeleton className="mb-2 h-3 w-36" /><GraphSkeleton /></CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

function ActivityGraph({ title, href, series, metric, total, paid, format = (value: number) => value.toLocaleString("en-ZA") }: {
  title: string;
  href: string;
  series?: { day: string; revenue?: number; invoiced?: number; issued: number; paid: number; created: number; delivered: number }[];
  metric: "invoiced" | "created" | "revenue";
  format?: (value: number) => string;
  total?: number;
  paid?: number;
}) {
  const now = new Date();
  const currentMonth = now.toISOString().slice(0, 7);
  const currentDays = Math.max(
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate(),
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).getUTCDate(),
  );
  const byDay = new Map<number, { day: number; previous?: number; current?: number }>(
    Array.from({ length: currentDays }, (_, i) => [i + 1, { day: i + 1 }]),
  );
  const hasHistory = !!series?.some(point => point[metric] !== undefined);
  for (const point of series ?? []) {
    const row = byDay.get(Number(point.day.slice(8)));
    if (row) row[point.day.startsWith(currentMonth) ? "current" : "previous"] = point[metric];
  }
  return (
    <Card className="min-w-0 rounded border border-border/70 bg-card shadow-sm">
      <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 space-y-0 p-3">
        <CardTitle className="text-sm">{title}</CardTitle>
        <Link href={href} className="text-xs text-primary hover:underline">View details</Link>
      </CardHeader>
      <CardContent className="px-3 pb-3">
        <div className="mb-2 flex flex-wrap items-baseline gap-x-3">
          {total !== undefined && <p className="text-[23px] font-medium tabular-nums">{format(total)} <span className="text-xs font-normal text-muted-foreground">all time</span></p>}
          {paid !== undefined && <p className="text-xs text-muted-foreground">{paid.toLocaleString("en-ZA")} paid</p>}
        </div>
        {hasHistory ? <div className="h-36" role="img" aria-label={`${title}, this month compared with last month`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={[...byDay.values()]} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" opacity={0.25} />
              <XAxis dataKey="day" minTickGap={20} tickLine={false} tick={{ fontSize: 10 }} />
              <YAxis allowDecimals={false} width={40} tickFormatter={value => Math.abs(value) >= 1000 ? `${Math.round(value / 1000)}k` : String(value)} tickLine={false} tick={{ fontSize: 10 }} />
              <Tooltip formatter={value => format(Number(value))} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line dataKey="previous" name="Last month" stroke="#828e9c" strokeWidth={1.75} strokeDasharray="4 3" dot={false} />
              <Line dataKey="current" name="This month" stroke="#8055c5" strokeWidth={2} dot={now.getUTCDate() === 1 ? { r: 3 } : false} />
            </LineChart>
          </ResponsiveContainer>
        </div> : <p className="py-6 text-xs text-muted-foreground">Activity history unavailable.</p>}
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
    <Card className="min-w-0 rounded border border-border/70 bg-card shadow-sm">
      <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 space-y-0 p-3 pb-1.5">
        <CardTitle className="text-sm">Quotations by source</CardTitle>
        <Link href="/quotes" className="text-xs text-primary hover:underline">View quotations</Link>
      </CardHeader>
      <CardContent className="px-3 pb-3">
        {requests.isPending ? (
          <div role="status" aria-label="Loading quotation activity">
            <Skeleton className="mb-1 h-7 w-12" />
            <Skeleton className="mb-2 h-3 w-40" />
            <GraphSkeleton />
          </div>
        ) : requests.isError ? (
          <p role="alert" className="text-sm text-muted-foreground">Could not load quotation activity.</p>
        ) : (
          <>
            <p className="text-[23px] font-medium tabular-nums">{total}</p>
            <p className="mb-2 text-xs text-muted-foreground">RFQs logged in the last 30 days</p>
            <div className="h-36" role="img" aria-label="Daily website and manually entered RFQs over the last 30 days">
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

function RankedCard({ title, rows, showClientIcon = false }: { title: string; showClientIcon?: boolean; rows: { label: string; value: string; change?: number | null }[] }) {
  return <Card className="rounded border border-border/70">
    <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">{title}</CardTitle><p className="text-xs text-muted-foreground">Month to date vs. same period last month</p></CardHeader>
    <CardContent className="px-3 pb-3">
      {rows.length ? <dl className="text-xs">{rows.map((row, index) => (
        <div key={index} className="grid grid-cols-[minmax(0,1fr)_auto_minmax(4.25rem,auto)] items-center gap-2 border-b border-border/40 py-1.5 last:border-0"><dt className="flex min-w-0 items-center gap-2"><span className="tabular-nums text-muted-foreground">{index + 1}.</span>{showClientIcon && <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"><UserRound className="size-3.5" /></span>}<span className="min-w-0 break-words">{row.label}</span></dt><dd className="shrink-0 tabular-nums">{row.value}</dd><dd className={`justify-self-end rounded px-1.5 py-0.5 text-right text-xs font-medium tabular-nums ${row.change == null || row.change === 0 ? "text-muted-foreground" : row.change > 0 ? "bg-blue-500/10 text-blue-700 dark:text-blue-300" : "bg-red-500/10 text-red-700 dark:text-red-300"}`} title={row.change == null ? "No previous-period activity" : undefined}>{row.change == null ? "—" : `${row.change > 0 ? "↑ " : row.change < 0 ? "↓ " : ""}${Math.abs(row.change).toFixed(1)}%`}</dd></div>
      ))}</dl> : <p className="text-sm text-muted-foreground">No data yet.</p>}
    </CardContent>
  </Card>;
}

function TransportModes({ air, sea }: { air: number; sea: number }) {
  const [selected, setSelected] = useState<string | null>(null);
  const modes = [{ name: "Air", value: air, color: "#8055c5" }, { name: "Sea", value: sea, color: "#238b87" }];
  const total = air + sea;
  const active = modes.find(mode => mode.name === selected);
  return (
    <Card className="rounded border-border/70">
      <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">Transport modes</CardTitle></CardHeader>
      <CardContent className="px-3 pb-3">
        {total ? (
          <div className="relative h-32">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={modes} dataKey="value" nameKey="name" innerRadius={39} outerRadius={57} stroke="none"
                  onClick={(_, index) => setSelected(value => value === modes[index].name ? null : modes[index].name)} className="cursor-pointer">
                  {modes.map(mode => <Cell key={mode.name} fill={mode.color} opacity={!active || active.name === mode.name ? 1 : 0.3} />)}
                </Pie>
                <Tooltip formatter={(value) => [`${value} shipments (${Math.round(Number(value) / total * 100)}%)`]} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-xl font-semibold tabular-nums">{active?.value ?? total}</span>
              <span className="text-xs text-muted-foreground">{active?.name ?? "Shipments"}</span>
            </div>
          </div>
        ) : <p className="py-6 text-sm text-muted-foreground">No air or sea shipments recorded.</p>}
        <div className="flex flex-wrap justify-center gap-1" aria-label="Filter transport modes">
          {modes.map(mode => (
            <Button key={mode.name} type="button" size="sm" variant="ghost" disabled={!total}
              aria-pressed={selected === mode.name} onClick={() => setSelected(selected === mode.name ? null : mode.name)}
              className="h-8 gap-1.5 px-2 text-xs aria-pressed:bg-muted">
              <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: mode.color }} />
              {mode.name} · {total ? Math.round(mode.value / total * 100) : 0}%
            </Button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export default function DashboardPage() {
  const { user } = useAuth();
  const { data: summary, isLoading: loadingSummary, isError } = useDashboardStats(user?.businessId);
  const cargoProfit = summary?.cargoProfitBreakdown ?? [];
  const money = (value: number) => new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR", maximumFractionDigits: 0 }).format(value);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard overview</h1>
        </div>
        {user?.businessId && <CreateOrderDialog businessId={user.businessId} trigger={
          <Button size="sm" variant="secondary" aria-label="New job" className="group h-9 min-w-9 justify-start gap-0 rounded-full px-2.5 shadow-none">
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span className="max-w-0 overflow-hidden whitespace-nowrap opacity-0 motion-safe:transition-[max-width,margin,opacity] motion-safe:duration-300 group-hover:ml-2 group-hover:max-w-40 group-hover:opacity-100 group-focus-visible:ml-2 group-focus-visible:max-w-40 group-focus-visible:opacity-100">New job</span>
          </Button>
        } />}
      </div>

      {loadingSummary ? (
        <DashboardSkeleton />
      ) : summary ? (
        <section aria-label="Dashboard metrics" className={metricsGrid}>
          <ActivityGraph title="Paid revenue" href="/finance" series={summary.activity} metric="revenue" total={summary.paidRevenue} format={money} />
          <Card className="min-w-0 rounded border border-border/70 bg-card shadow-sm">
            <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-2"><div><CardTitle className="text-sm">Profit by cargo</CardTitle><p className="mt-1 text-xs text-muted-foreground">Month to date vs. same period last month</p></div>{cargoProfit[0]?<div className="text-right"><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Top contributor</p><p className="mt-1 max-w-28 truncate text-sm font-semibold">{cargoProfit[0].name}</p></div>:null}</CardHeader>
            <CardContent>
              {cargoProfit.some(cargo => cargo.currentProfit !== undefined) ? (
                <div className="h-40" role="img" aria-label="Profit by cargo type in rand">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={cargoProfit} margin={{ top: 8, right: 4, left: 0, bottom: 4 }}>
                      <CartesianGrid vertical={false} strokeDasharray="3 3" opacity={0.25} />
                      <XAxis dataKey="name" tickLine={false} tick={{ fontSize: 10 }} tickFormatter={name => String(name).length > 12 ? String(name).slice(0, 11) + "…" : String(name)} />
                      <YAxis width={38} axisLine={false} tickLine={false} tick={{ fontSize: 10 }} tickFormatter={value => Math.abs(value) >= 1000 ? `${Math.round(value / 1000)}k` : String(value)} />
                      <Tooltip formatter={(value, name) => [money(Number(value)), String(name)]} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line dataKey="previousProfit" name="Last month" stroke="#9ca8b6" strokeWidth={1.75} />
                      <Line dataKey="currentProfit" name="This month" stroke="#8055c5" strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : <p className="py-6 text-sm text-muted-foreground">Confirm invoice payments and record job costs to see profit by cargo.</p>}
            </CardContent>
          </Card>
          <QuotationsChart businessId={user?.businessId} />
          <RankedCard showClientIcon title="Top clients by paid revenue" rows={summary.topClients.map(client => ({ label: client.name, value: money(client.amount), change: client.change }))} />
          <RankedCard title="Top cargo types by jobs" rows={summary.productBreakdown.map(product => ({ label: product.name, value: String(product.orderCount), change: product.change }))} />
          <TransportModes air={summary.airOrders} sea={summary.seaOrders} />
          <div className={activityGrid}>
            <ActivityGraph title="Invoices created" href="/finance" series={summary.activity} metric="invoiced" total={summary.totalInvoices} paid={summary.paidInvoiceCount} />
            <ActivityGraph title="Shipments created" href="/orders" series={summary.activity} metric="created" total={summary.totalOrders} />
          </div>
        </section>
      ) : isError ? <p role="alert">Could not load dashboard metrics.</p> : null}
    </div>
  );
}

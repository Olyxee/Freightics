import { Router } from "express";
import { quoteRequestsTable } from "@workspace/db";
import { inArray } from "drizzle-orm";
import { db, ordersTable, emailNotificationsTable, customersTable, callRecordsTable, invoicesTable, jobCostsTable } from "@workspace/db";
import { eq, and, gte, sql, desc } from "drizzle-orm";
import { requireAuth } from "../lib/auth";
import { CANCELLED_STATUS, isLogisticsTerminal, normalizeLogisticsStatus } from "@workspace/order-statuses";

const router = Router();

// Shipment-stage bucket for one order's `currentStatus`, aware of BOTH status
// vocabularies in play (see lib/order-statuses):
//   - Legacy/generic orders (no transportMode): the original closed set of
//     ORDER_STATUSES strings ("Order received", "Processing", …).
//   - AIR/SEA orders (transportMode set — mandatory for every order created
//     today): the transport-aware LOGISTICS_STATUS_FLOWS codes, normalized
//     through the same `normalizeLogisticsStatus`/`isLogisticsTerminal`
//     helpers the public tracking page and Finance module already use, so a
//     legacy logistics code (e.g. "VESSEL_DEPARTED") and its current
//     equivalent ("DEPARTED") land in the same bucket instead of the current
//     status being compared against a hardcoded legacy-only string list that
//     the new codes can never match.
//
// NOTE: AIR/SEA shipments have no "delayed" status in the flow — a delay is
// recorded as a tracking-event exception (exceptionType on tracking_events),
// not a currentStatus value, so it cannot be classified as "delayed" here.
// Reflecting AIR/SEA delays in this KPI would need a query against
// tracking_events and a design decision on what "currently delayed" means;
// that's out of scope for this fix and is called out separately.
type StageBucket = "active" | "delayed" | "delivered" | "cancelled";

function stageBucketFor(order: { currentStatus: string; transportMode: string | null }): StageBucket | null {
  if (order.transportMode) {
    if (order.currentStatus === CANCELLED_STATUS) return "cancelled";
    if (isLogisticsTerminal(order.currentStatus)) return "delivered";
    return "active";
  }
  switch (order.currentStatus) {
    case "Order received":
    case "Processing":
    case "In transit":
    case "Out for delivery":
      return "active";
    case "Delayed":
      return "delayed";
    case "Delivered":
      return "delivered";
    case "Cancelled":
    case "Failed delivery":
      return "cancelled";
    default:
      // e.g. "Created" — matches the original code's behaviour of leaving
      // this status out of all four buckets.
      return null;
  }
}

router.get("/dashboard/summary", requireAuth, async (req, res) => {
  try {
    const businessId = (req as any).businessId;

    const [orders, emailsToday, escalatedToday, callsToday, invoices, customers, jobCosts, rfqCounts] = await Promise.all([
      db.select().from(ordersTable).where(eq(ordersTable.businessId, businessId)),
      db
        .select()
        .from(emailNotificationsTable)
        .leftJoin(ordersTable, eq(emailNotificationsTable.orderId, ordersTable.id))
        .where(
          and(
            eq(ordersTable.businessId, businessId),
            eq(emailNotificationsTable.status, "sent"),
            gte(
              emailNotificationsTable.createdAt,
              new Date(new Date().setHours(0, 0, 0, 0)),
            ),
          ),
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(callRecordsTable)
        .where(
          and(
            eq(callRecordsTable.businessId, businessId),
            eq(callRecordsTable.escalated, true),
            gte(callRecordsTable.createdAt, new Date(new Date().setHours(0, 0, 0, 0))),
          ),
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(callRecordsTable)
        .where(
          and(
            eq(callRecordsTable.businessId, businessId),
            gte(callRecordsTable.createdAt, new Date(new Date().setHours(0, 0, 0, 0))),
          ),
        ),
      db.select().from(invoicesTable).where(eq(invoicesTable.businessId, businessId)),
      db.select().from(customersTable).where(eq(customersTable.businessId, businessId)),
      db.select().from(jobCostsTable).where(eq(jobCostsTable.businessId, businessId)),
      db.select({ total: sql<number>`count(*)::int` }).from(quoteRequestsTable).where(and(eq(quoteRequestsTable.businessId, businessId), inArray(quoteRequestsTable.source, ["website", "email"]))),
    ]);

    const stageBuckets = orders.map((o) => stageBucketFor(o));

    const rankCounts = (values: Array<string | null | undefined>) => {
      const counts = new Map<string, number>();
      for (const raw of values) {
        const value = raw?.trim();
        if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    };
    const rankedProducts = rankCounts(orders.map((order) => order.cargoType));
    const rankedRoutes = rankCounts(orders.map((order) => order.origin && order.destination ? `${order.origin} → ${order.destination}` : null));
    const topProduct = rankedProducts[0] ?? null;
    const topRoute = rankedRoutes[0] ?? null;
    const paidInvoices = invoices.filter((invoice) => invoice.status === "paid");
    const paidByCustomer = new Map<string, number>();
    for (const invoice of paidInvoices) {
      paidByCustomer.set(invoice.customerId, (paidByCustomer.get(invoice.customerId) ?? 0) + Number(invoice.total || 0));
    }
    const topCustomerEntry = [...paidByCustomer.entries()].sort((a, b) => b[1] - a[1])[0] ?? null;
    const topCustomer = topCustomerEntry
      ? customers.find((customer) => customer.id === topCustomerEntry[0])
      : null;
    const paidRevenue = paidInvoices.reduce((total, invoice) => total + Number(invoice.total || 0), 0);
    const costsByOrder = new Map<string, number>();
    for (const cost of jobCosts) costsByOrder.set(cost.orderId, (costsByOrder.get(cost.orderId) ?? 0) + Number(cost.amount || 0));
    const ordersById = new Map(orders.map((order) => [order.id, order]));
    const profitByCargo = new Map<string, { revenue: number; cost: number; jobCount: number }>();
    for (const invoice of paidInvoices) {
      const order = ordersById.get(invoice.orderId);
      const cargo = order?.cargoType?.trim();
      if (!cargo) continue;
      const current = profitByCargo.get(cargo) ?? { revenue: 0, cost: 0, jobCount: 0 };
      current.revenue += Number(invoice.total || 0);
      current.cost += costsByOrder.get(invoice.orderId) ?? 0;
      current.jobCount += 1;
      profitByCargo.set(cargo, current);
    }
    const cargoProfitBreakdown = [...profitByCargo.entries()]
      .map(([name, values]) => ({ name, ...values, profit: values.revenue - values.cost }))
      .sort((a, b) => b.profit - a.profit || b.revenue - a.revenue)
      .slice(0, 5);
    const now = new Date();
    const activityStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const activityLength = Math.round((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - activityStart.getTime()) / 86400000) + 1;
    const activity = Array.from({ length: activityLength }, (_, index) => {
      const day = new Date(activityStart.getTime() + index * 86400000);
      return { day: day.toISOString().slice(0, 10), revenue: 0, invoiced: 0, issued: 0, paid: 0, created: 0, delivered: 0 };
    });
    const activityByDay = new Map(activity.map(point => [point.day, point]));
    function countActivity(date: Date | null, metric: "invoiced" | "issued" | "paid" | "created" | "delivered") {
      if (!date) return;
      const point = activityByDay.get(date.toISOString().slice(0, 10));
      if (point) point[metric]++;
    }
    for (const invoice of invoices) {
      countActivity(invoice.createdAt, "invoiced");
      countActivity(invoice.sentAt, "issued");
      if (invoice.status === "paid") {
        const paidDate = invoice.paidAt ?? invoice.updatedAt;
        countActivity(paidDate, "paid");
        const point = activityByDay.get(paidDate.toISOString().slice(0, 10));
        if (point) point.revenue += Number(invoice.total || 0);
      }
    }
    for (const order of orders) {
      countActivity(order.createdAt, "created");
      countActivity(order.deliveredAt, "delivered");
    }
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const previousStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const previousEnd = Math.min(monthStart.getTime(), previousStart.getTime() + now.getTime() - monthStart.getTime());
    const cargoPeriod = new Map<string, [number, number]>();
    const clientPeriod = new Map<string, [number, number]>();
    const cargoProfitPeriod = new Map<string, [number, number]>();
    function addPeriod(map: Map<string, [number, number]>, key: string, date: Date, amount: number) {
      const time = date.getTime();
      const period = time >= monthStart.getTime() && time <= now.getTime() ? 0
        : time >= previousStart.getTime() && time < previousEnd ? 1 : null;
      if (period === null) return;
      const totals = map.get(key) ?? [0, 0];
      totals[period] += amount;
      map.set(key, totals);
    }
    for (const order of orders) {
      if (order.cargoType?.trim()) addPeriod(cargoPeriod, order.cargoType.trim(), order.createdAt, 1);
    }
    for (const invoice of paidInvoices) {
      if (invoice.paidAt) addPeriod(clientPeriod, invoice.customerId, invoice.paidAt, Number(invoice.total || 0));
      const cargo = ordersById.get(invoice.orderId)?.cargoType?.trim();
      if (cargo && invoice.paidAt) {
        addPeriod(cargoProfitPeriod, cargo, invoice.paidAt, Number(invoice.total || 0) - (costsByOrder.get(invoice.orderId) ?? 0));
      }
    }
    function periodChange(totals?: [number, number]) {
      return totals && totals[1] > 0 ? (totals[0] / totals[1] - 1) * 100 : null;
    }
    const revenueByMonth = Array.from({ length: 6 }, (_, index) => {
      const date = new Date(now.getFullYear(), now.getMonth() - (5 - index), 1);
      const month = date.toLocaleString("en-ZA", { month: "short" });
      const amount = paidInvoices
        .filter((invoice) => {
          const paidDate = invoice.paidAt ?? invoice.updatedAt;
          return paidDate.getFullYear() === date.getFullYear() && paidDate.getMonth() === date.getMonth();
        })
        .reduce((total, invoice) => total + Number(invoice.total || 0), 0);
      return { month, amount };
    });

    const summary = {
      totalOrders: orders.length,
      activeDeliveries: stageBuckets.filter((b) => b === "active").length,
      delayedOrders: stageBuckets.filter((b) => b === "delayed").length,
      quotationsReceived: rfqCounts[0]?.total ?? 0,
      deliveredOrders: stageBuckets.filter((b) => b === "delivered").length,
      cancelledOrders: stageBuckets.filter((b) => b === "cancelled").length,
      emailsSentToday: emailsToday.length,
      escalatedCallsToday: escalatedToday[0]?.count ?? 0,
      callsToday: callsToday[0]?.count ?? 0,
      unpaidInvoices: invoices.filter((i) => i.status === "sent" || i.status === "overdue").length,
      totalInvoices: invoices.length,
      paidInvoiceCount: paidInvoices.length,
      activity,
      ordersAwaitingSupplierTracking: orders.filter((o) => !!o.transportMode && !o.supplierTrackingNumber).length,
      airOrders: orders.filter((o) => o.transportMode === "AIR").length,
      seaOrders: orders.filter((o) => o.transportMode === "SEA").length,
      // Same "delayed" caveat as stageBucketFor: this can only ever reflect
      // legacy/generic orders today, since AIR/SEA delay isn't a status.
      delayedOrStuckShipments: stageBuckets.filter((b) => b === "delayed").length,
      paidRevenue,
      topProduct: topProduct ? { name: topProduct[0], orderCount: topProduct[1] } : null,
      productBreakdown: rankedProducts.slice(0, 5).map(([name, orderCount]) => ({ name, orderCount, change: periodChange(cargoPeriod.get(name)) })),
      cargoProfitBreakdown: cargoProfitBreakdown.map(cargo => ({
        ...cargo,
        currentProfit: cargoProfitPeriod.get(cargo.name)?.[0] ?? 0,
        previousProfit: cargoProfitPeriod.get(cargo.name)?.[1] ?? 0,
      })),
      revenueByMonth,
      topClients: [...paidByCustomer.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([id, amount]) => {
          const customer = customers.find(item => item.id === id);
          return { id, name: customer?.companyName || customer?.fullName || "Unknown customer", amount, change: periodChange(clientPeriod.get(id)) };
        }),
      topRoute: topRoute ? { name: topRoute[0], orderCount: topRoute[1] } : null,
      topCustomer: topCustomerEntry ? {
        id: topCustomerEntry[0],
        name: topCustomer?.fullName ?? "Unknown customer",
        companyName: topCustomer?.companyName ?? null,
        paidAmount: topCustomerEntry[1],
      } : null,
    };

    res.json(summary);
  } catch (err) {
    req.log.error({ err }, "Failed to get dashboard summary");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/dashboard/recent-orders", requireAuth, async (req, res) => {
  try {
    const businessId = (req as any).businessId;

    const orders = await db
      .select()
      .from(ordersTable)
      .leftJoin(
        customersTable,
        and(
          eq(ordersTable.customerId, customersTable.id),
          eq(customersTable.businessId, businessId),
        ),
      )
      .where(eq(ordersTable.businessId, businessId))
      .orderBy(desc(ordersTable.updatedAt))
      .limit(10);

    const result = orders.map(({ orders: o, customers: c }) => ({
      id: o.id,
      trackingId: o.trackingId,
      orderReference: o.orderReference,
      currentStatus: o.currentStatus,
      estimatedDeliveryDate: o.estimatedDeliveryDate,
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
      customer: c
        ? {
            id: c.id,
            businessId: c.businessId,
            fullName: c.fullName,
            email: c.email,
            phone: c.phone,
            companyName: c.companyName,
            address: c.address,
            createdAt: c.createdAt.toISOString(),
          }
        : null,
    }));

    res.json(result);
  } catch (err) {
    req.log.error({ err }, "Failed to get recent orders");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/dashboard/status-breakdown", requireAuth, async (req, res) => {
  try {
    const businessId = (req as any).businessId;

    // Grouped in application code (not SQL) so AIR/SEA orders can be
    // normalized through normalizeLogisticsStatus first — otherwise a legacy
    // logistics code (e.g. "VESSEL_DEPARTED") and its current equivalent
    // ("DEPARTED") would group into separate rows for the same real stage.
    // Legacy/generic orders (no transportMode) are grouped by their raw
    // status as before; normalizeLogisticsStatus is a no-op for those
    // strings since they're not keys in LEGACY_STATUS_MAP.
    const rows = await db
      .select({ currentStatus: ordersTable.currentStatus, transportMode: ordersTable.transportMode })
      .from(ordersTable)
      .where(eq(ordersTable.businessId, businessId));

    const counts = new Map<string, number>();
    for (const row of rows) {
      const status = row.transportMode
        ? normalizeLogisticsStatus(row.currentStatus)
        : row.currentStatus;
      counts.set(status, (counts.get(status) ?? 0) + 1);
    }
    const breakdown = [...counts.entries()].map(([status, count]) => ({ status, count }));

    res.json(breakdown);
  } catch (err) {
    req.log.error({ err }, "Failed to get status breakdown");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

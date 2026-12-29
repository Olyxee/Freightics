import { db, businessesTable, customersTable, invoicesTable, ordersTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { logisticsFlow } from "@workspace/order-statuses";
import { sendInvoiceEmail } from "./email";
import { logger } from "./logger";

export type InvoiceTiming = "acceptance" | "arrival";

export async function quotationInvoiceTiming(businessId: string): Promise<InvoiceTiming> {
  try {
    const result = await db.execute<{ timing: InvoiceTiming }>(sql`
      SELECT timing FROM quotation_invoice_settings WHERE business_id = ${businessId}
    `);
    return result.rows[0]?.timing ?? "acceptance";
  } catch (error) {
    if (missingTimingTables(error)) return "acceptance";
    throw error;
  }
}

function missingTimingTables(error: unknown) {
  const failure = error as { code?: string; cause?: { code?: string } };
  return (failure.cause?.code ?? failure.code) === "42P01";
}

const destinationStatuses = [...new Set([
  ...["AIR", "SEA"].flatMap(mode => {
    const flow = logisticsFlow(mode) ?? [];
    return flow.slice(flow.indexOf("ARRIVED_AT_DESTINATION"));
  }),
  "VESSEL_ARRIVED", "DELIVERED_COLLECTED", "DELIVERED", "Delivered",
  "READY_FOR_COLLECTION_DELIVERY", "OUT_FOR_DELIVERY", "Out for delivery",
])];

export async function invoiceAwaitsArrival(invoiceId: string) {
  try {
    const availability = await db.execute<{ available: boolean }>(sql`
      SELECT to_regclass('arrival_invoice_jobs') IS NOT NULL AS available
    `);
    if (!availability.rows[0]?.available) return false;
    const result = await db.execute(sql`SELECT 1 FROM arrival_invoice_jobs WHERE invoice_id = ${invoiceId}`);
    return result.rows.length > 0;
  } catch (error) {
    if (missingTimingTables(error)) return false;
    throw error;
  }
}

export function invoiceDueDate(paymentTerms: string | null | undefined, issueDate = new Date()): Date {
  const match = paymentTerms?.match(/\b(\d{1,3})\s*days?\b/i);
  const due = new Date(issueDate);
  due.setUTCDate(due.getUTCDate() + (match ? Math.min(Number(match[1]), 365) : 0));
  return due;
}

export async function sendArrivalInvoices() {
  try {
    const batch = await db.execute<{ invoice_id: string; recipient: string; issue_at: Date | string }>(sql`
      WITH ready AS (
        SELECT j.invoice_id FROM arrival_invoice_jobs j
        JOIN invoices i ON i.id = j.invoice_id
        JOIN orders o ON o.id = i.order_id AND o.business_id = i.business_id AND o.invoice_id = i.id
        WHERE j.next_attempt_at <= now() AND i.status = 'draft'
          AND o.current_status IN (${sql.join(destinationStatuses.map(status => sql`${status}`), sql`, `)})
        ORDER BY j.next_attempt_at LIMIT 5 FOR UPDATE OF j SKIP LOCKED
      )
      UPDATE arrival_invoice_jobs j
      SET attempts = j.attempts + 1,
          issue_at = COALESCE(j.issue_at, now()),
          next_attempt_at = now() + (LEAST(60, power(2, LEAST(j.attempts, 6))) * INTERVAL '5 minutes')
      FROM ready WHERE j.invoice_id = ready.invoice_id
      RETURNING j.invoice_id, j.recipient, j.issue_at
    `);
    await Promise.all(batch.rows.map(async ({ invoice_id, recipient, issue_at }) => {
      try {
        const [record] = await db.select({ invoice: invoicesTable, order: ordersTable, customer: customersTable, business: businessesTable })
          .from(invoicesTable)
          .innerJoin(ordersTable, and(eq(ordersTable.id, invoicesTable.orderId), eq(ordersTable.businessId, invoicesTable.businessId), eq(ordersTable.invoiceId, invoicesTable.id)))
          .innerJoin(customersTable, and(eq(customersTable.id, invoicesTable.customerId), eq(customersTable.businessId, invoicesTable.businessId)))
          .innerJoin(businessesTable, eq(businessesTable.id, invoicesTable.businessId))
          .where(and(eq(invoicesTable.id, invoice_id), eq(invoicesTable.status, "draft")));
        if (!record || !destinationStatuses.includes(record.order.currentStatus)) return;
        const { invoice, order, customer, business } = record;
        const address = business.invoiceAddress || business.location;
        if (!address?.trim()) return;
        const issueDate = new Date(issue_at);
        const dueDate = invoiceDueDate(business.invoicePaymentTerms, issueDate);
        const delivery = await sendInvoiceEmail({
          idempotencyKey: `arrival-invoice/${invoice.id}`,
          businessId: business.id, senderBusinessName: business.name, customerEmail: recipient || customer.email,
          customerName: customer.fullName, customerAddress: customer.address, customerPhone: customer.phone,
          invoiceNumber: invoice.invoiceNumber, createdAt: issueDate, dueDate,
          description: order.cargoType || order.description || "Freight services", serviceDetails: order.serviceRequired || "", quantity: 1,
          subtotal: Number(invoice.subtotal), additionalCharges: Number(invoice.additionalCharges), total: Number(invoice.total),
          currency: invoice.currency, businessName: business.invoiceLegalName || business.name,
          supportEmail: business.invoiceEmail || business.supportEmail, businessPhone: business.invoicePhone || business.phone,
          businessAddress: address, logoUrl: business.businessLogoUrl || business.invoiceLogoUrl,
          companyRegistration: business.invoiceRegistrationNumber || undefined, taxNumber: business.invoiceTaxNumber,
          paymentDetails: business.invoicePaymentDetails, paymentTerms: business.invoicePaymentTerms,
          footerNote: business.invoiceFooterNote, primaryColor: business.primaryBrandColour,
          trackingId: order.trackingId, orderReference: order.orderReference, jobNumber: order.jobNumber,
          origin: order.origin, destination: order.destination, transportMode: order.transportMode,
        });
        if (!delivery.success) return;
        await db.transaction(async tx => {
          const [sent] = await tx.update(invoicesTable).set({ status: "sent", sentAt: issueDate, dueDate, updatedAt: issueDate })
            .where(and(eq(invoicesTable.id, invoice.id), eq(invoicesTable.businessId, business.id), eq(invoicesTable.status, "draft"))).returning({ id: invoicesTable.id });
          if (sent) await tx.update(ordersTable).set({ billingStatus: "AWAITING_PAYMENT", updatedAt: issueDate })
            .where(and(eq(ordersTable.id, order.id), eq(ordersTable.businessId, business.id), eq(ordersTable.billingStatus, "INVOICED")));
          await tx.execute(sql`DELETE FROM arrival_invoice_jobs WHERE invoice_id = ${invoice.id}`);
        });
      } catch (err) {
        logger.error({ err, invoiceId: invoice_id }, "Automatic arrival invoice attempt failed");
      }
    }));
  } catch (err) {
    if (!missingTimingTables(err)) logger.error({ err }, "Could not process arrival invoices");
  }
}

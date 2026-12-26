import { Router } from "express";
import {
  db,
  businessesTable,
  auditLogsTable,
  customersTable,
  ordersTable,
  trackingEventsTable,
  emailNotificationsTable,
  smsNotificationsTable,
  usersTable,
  notificationEventsTable,
  notificationDeliveriesTable,
  billingEventsTable,
  apiKeysTable,
  callRecordsTable,
  callUsageTable,
  invoicesTable,
  jobCostsTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { UpdateBusinessBody } from "@workspace/api-zod";
import { getPlan, isScaleBillingLive, SCALE_BILLING_START_LABEL } from "@workspace/plans";
import { requireAuth, requireMinimumRole } from "../lib/auth";
import { generateId, isPrefixConflict } from "../lib/id";
import { getMonthlyEmailUsage } from "../lib/email-usage";
import { DEMO_BUSINESS_ID } from "./auth";
import { SESSION_COOKIE, sessionCookieOptions } from "../lib/session";
import { expireLapsedSubscription } from "../lib/subscription-lifecycle";

const DEMO_BUSINESS = {
  id: DEMO_BUSINESS_ID,
  name: "Demo Business",
  slug: "demo-business",
  websiteUrl: "",
  supportEmail: "demo@demo.com",
  industry: null,
  employeeCount: null,
  location: null,
  phone: null,
  emailGreeting: null,
  emailSignature: null,
  emailFooterNote: null,
  trackingIdPrefix: "TRK",
  allowedOrigins: null,
  customerTrackingPageUrl: null,
  monthlyEmailLimit: 500,
  emailUsageThisMonth: 0,
  onboardingCompleted: true,
  plan: "beta",
  subscriptionStatus: "beta",
  trialStartsAt: null,
  trialEndsAt: null,
  currentPeriodEnd: null,
  emailNotificationsUsed: 0,
  smsNotificationsUsed: 0,
  businessLogoUrl: null,
  invoiceLegalName: null, invoiceRegistrationNumber: null, invoiceTaxNumber: null,
  invoiceAddress: null, invoiceEmail: null, invoicePhone: null, invoiceLogoUrl: null,
  invoicePaymentDetails: null, invoicePaymentTerms: null, invoiceFooterNote: null,
  emailSenderName: null,
  primaryBrandColour: null,
  removeOlyxeeBranding: false,
  callCentreEnabled: false,
  createdAt: new Date("2024-01-01").toISOString(),
};

const router = Router();

function serialize(
  business: typeof businessesTable.$inferSelect,
  emailUsageThisMonth: number,
) {
  return {
    id: business.id,
    name: business.name,
    slug: business.slug,
    websiteUrl: business.websiteUrl,
    supportEmail: business.supportEmail,
    industry: business.industry,
    employeeCount: business.employeeCount,
    location: business.location,
    phone: business.phone,
    emailGreeting: business.emailGreeting,
    emailSignature: business.emailSignature,
    emailFooterNote: business.emailFooterNote,
    trackingIdPrefix: business.trackingIdPrefix,
    allowedOrigins: business.allowedOrigins,
    customerTrackingPageUrl: business.customerTrackingPageUrl,
    monthlyEmailLimit: business.monthlyEmailLimit,
    emailUsageThisMonth,
    onboardingCompleted: business.onboardingCompleted,
    plan: business.plan,
    subscriptionStatus: business.subscriptionStatus,
    trialStartsAt: business.trialStartsAt ? business.trialStartsAt.toISOString() : null,
    trialEndsAt: business.trialEndsAt ? business.trialEndsAt.toISOString() : null,
    currentPeriodEnd: business.currentPeriodEnd
      ? business.currentPeriodEnd.toISOString()
      : null,
    emailNotificationsUsed: business.emailNotificationsUsed,
    smsNotificationsUsed: business.smsNotificationsUsed,
    businessLogoUrl: business.businessLogoUrl,
    invoiceLegalName: business.invoiceLegalName,
    invoiceRegistrationNumber: business.invoiceRegistrationNumber,
    invoiceTaxNumber: business.invoiceTaxNumber,
    invoiceAddress: business.invoiceAddress,
    invoiceEmail: business.invoiceEmail,
    invoicePhone: business.invoicePhone,
    invoiceLogoUrl: business.invoiceLogoUrl,
    invoicePaymentDetails: business.invoicePaymentDetails,
    invoicePaymentTerms: business.invoicePaymentTerms,
    invoiceFooterNote: business.invoiceFooterNote,
    emailSenderName: business.emailSenderName,
    primaryBrandColour: business.primaryBrandColour,
    removeOlyxeeBranding: business.removeOlyxeeBranding,
    callCentreEnabled: business.callCentreEnabled,
    createdAt: business.createdAt.toISOString(),
  };
}

router.get("/business", requireAuth, async (req, res) => {
  const businessId = (req as any).businessId;

  try {
    const stored = await db.query.businessesTable.findFirst({
      where: eq(businessesTable.id, businessId),
    });
    // A cancelled / non-renewing paid plan drops to Starter once its paid
    // period has ended (no scheduler: applied on read; never throws).
    const business = stored ? await expireLapsedSubscription(stored) : stored;

    if (!business) {
      // Demo session before the lazy seed has run - fall back to the
      // hardcoded snapshot so demo login always works. Once the seeded row
      // exists we serve it from the DB like any other business, so edits
      // (e.g. setting the industry) are actually reflected.
      if (businessId === DEMO_BUSINESS_ID) {
        res.json(DEMO_BUSINESS);
        return;
      }
      res.status(404).json({ error: "Business not found" });
      return;
    }

    const emailUsageThisMonth = await getMonthlyEmailUsage(businessId);
    res.json(serialize(business, emailUsageThisMonth));
  } catch (err) {
    req.log.error({ err }, "Failed to get business");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/team/members", requireAuth, async (req, res) => {
  const businessId = (req as any).businessId as string;
  if (businessId === DEMO_BUSINESS_ID) {
    res.json({ data: [{ id: "demo-usr-000000000001", name: "Demo User", email: "demo@demo.com", role: "owner", avatarUrl: null, lastActiveAt: new Date().toISOString() }] });
    return;
  }
  try {
    const members = await db
      .select({ id: usersTable.id, name: usersTable.name, email: usersTable.email, role: usersTable.role, avatarUrl: usersTable.avatarUrl, lastActiveAt: usersTable.lastActiveAt })
      .from(usersTable)
      .where(eq(usersTable.businessId, businessId));
    res.json({ data: members });
  } catch (err) {
    req.log?.error({ err }, "Failed to list team members");
    res.status(500).json({ error: "Could not load team members" });
  }
});

router.put("/business", requireAuth, requireMinimumRole("admin"), async (req, res) => {
  try {
    const businessId = (req as any).businessId;
    const userId = (req as any).userId;
    const parse = UpdateBusinessBody.safeParse(req.body);
    if (!parse.success) {
      res.status(400).json({ error: "Invalid input", details: parse.error.issues });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      const existing = await tx.query.businessesTable.findFirst({
        where: eq(businessesTable.id, businessId),
      });
      if (!existing) return null;

      // Email customization fields use `in` to distinguish "explicitly cleared
      // by the admin" (null/empty → fall back to defaults in the template) from
      // "not in payload" (keep existing value).
      const next = {
        name: parse.data.name ?? existing.name,
        industry: parse.data.industry ?? existing.industry,
        employeeCount: parse.data.employeeCount ?? existing.employeeCount,
        location: parse.data.location ?? existing.location,
        phone: parse.data.phone ?? existing.phone,
        websiteUrl: parse.data.websiteUrl ?? existing.websiteUrl,
        supportEmail: parse.data.supportEmail ?? existing.supportEmail,
        emailGreeting: "emailGreeting" in parse.data
          ? parse.data.emailGreeting ?? null : existing.emailGreeting,
        emailSignature: "emailSignature" in parse.data
          ? parse.data.emailSignature ?? null : existing.emailSignature,
        emailFooterNote: "emailFooterNote" in parse.data
          ? parse.data.emailFooterNote ?? null : existing.emailFooterNote,
        // Tracking prefix: normalize to A–Z and clamp to 3–5 chars before
        // persisting so the DB never holds malformed values regardless of
        // what the client sends. Empty/invalid input clears the column,
        // which makes order creation fall back to the "OLY" default.
        trackingIdPrefix: "trackingIdPrefix" in parse.data
          ? (() => {
              const raw = parse.data.trackingIdPrefix ?? "";
              const cleaned = raw.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 5);
              return cleaned.length >= 3 ? cleaned : null;
            })()
          : existing.trackingIdPrefix,
        allowedOrigins: "allowedOrigins" in parse.data
          ? (() => {
              const raw = parse.data.allowedOrigins ?? "";
              // Trim, drop trailing slashes, drop empties, dedupe - same
              // shape the admin UI normalizes to, applied server-side as a
              // defense in depth.
              const list = Array.from(
                new Set(
                  raw
                    .split(",")
                    .map((s) => s.trim().replace(/\/+$/, ""))
                    .filter(Boolean),
                ),
              );
              return list.length > 0 ? list.join(",") : null;
            })()
          : existing.allowedOrigins,
        customerTrackingPageUrl: "customerTrackingPageUrl" in parse.data
          ? (() => {
              const raw = parse.data.customerTrackingPageUrl?.trim() ?? "";
              if (!raw) return null;
              try {
                const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
                return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
              } catch {
                return null;
              }
            })()
          : existing.customerTrackingPageUrl,
        businessLogoUrl: "businessLogoUrl" in parse.data
          ? parse.data.businessLogoUrl ?? null : existing.businessLogoUrl,
        primaryBrandColour: "primaryBrandColour" in parse.data
          ? parse.data.primaryBrandColour ?? null : existing.primaryBrandColour,
        invoiceLegalName: "invoiceLegalName" in parse.data ? parse.data.invoiceLegalName ?? null : existing.invoiceLegalName,
        invoiceRegistrationNumber: "invoiceRegistrationNumber" in parse.data ? parse.data.invoiceRegistrationNumber ?? null : existing.invoiceRegistrationNumber,
        invoiceTaxNumber: "invoiceTaxNumber" in parse.data ? parse.data.invoiceTaxNumber ?? null : existing.invoiceTaxNumber,
        invoiceAddress: "invoiceAddress" in parse.data ? parse.data.invoiceAddress ?? null : existing.invoiceAddress,
        invoiceEmail: "invoiceEmail" in parse.data ? parse.data.invoiceEmail ?? null : existing.invoiceEmail,
        invoicePhone: "invoicePhone" in parse.data ? parse.data.invoicePhone ?? null : existing.invoicePhone,
        invoiceLogoUrl: "invoiceLogoUrl" in parse.data ? parse.data.invoiceLogoUrl ?? null : existing.invoiceLogoUrl,
        invoicePaymentDetails: "invoicePaymentDetails" in parse.data ? parse.data.invoicePaymentDetails ?? null : existing.invoicePaymentDetails,
        invoicePaymentTerms: "invoicePaymentTerms" in parse.data ? parse.data.invoicePaymentTerms ?? null : existing.invoicePaymentTerms,
        invoiceFooterNote: "invoiceFooterNote" in parse.data ? parse.data.invoiceFooterNote ?? null : existing.invoiceFooterNote,
        onboardingCompleted:
          parse.data.onboardingCompleted ?? existing.onboardingCompleted,
      };

      // Auto-allow the business's own website to call the public tracking API.
      // We derive the origin (scheme + host) from their websiteUrl and merge it
      // into allowedOrigins so a business with a site never has to manually
      // configure CORS to embed order tracking. Any manually-added origins are
      // preserved alongside it.
      const websiteOrigin = (() => {
        const v = (next.websiteUrl || "").trim();
        if (!v) return null;
        try {
          const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
          if (u.protocol !== "http:" && u.protocol !== "https:") return null;
          return u.origin;
        } catch {
          return null;
        }
      })();
      if (websiteOrigin) {
        const current = (next.allowedOrigins || "")
          .split(",")
          .map((s) => s.trim().replace(/\/+$/, ""))
          .filter(Boolean);
        next.allowedOrigins = Array.from(
          new Set([...current, websiteOrigin]),
        ).join(",");
      }

      const rows = await tx
        .update(businessesTable)
        .set(next)
        .where(eq(businessesTable.id, businessId))
        .returning();

      await tx.insert(auditLogsTable).values({
        id: generateId(),
        businessId,
        userId,
        action: "UPDATE_BUSINESS",
        entityType: "business",
        entityId: businessId,
        metadata: { changes: parse.data },
      });

      return rows[0]!;
    });

    if (!updated) {
      res.status(404).json({ error: "Business not found" });
      return;
    }

    const emailUsageThisMonth = await getMonthlyEmailUsage(businessId);
    res.json(serialize(updated, emailUsageThisMonth));
  } catch (err) {
    if (isPrefixConflict(err)) {
      res.status(409).json({
        error: "That tracking prefix is already used by another business. Please choose a different one.",
      });
      return;
    }
    req.log.error({ err }, "Failed to update business");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Hard-delete the current user's business and every row that belongs to it.
// Irreversible. We block the demo account so the public demo can't be wiped.
// Non-charging plan selection during the rollout period ONLY. Businesses may
// join Scale or Starter before the billing start date without any payment.
// Once billing is live (isScaleBillingLive(), 30 September 2026), BOTH plans
// require real checkout (POST /billing/initialize) instead — this applies
// uniformly whether it's a business's first plan selection off "beta" or a
// downgrade from an already-paid plan back to Starter. No money is ever
// processed here.
router.post("/business/select-plan", requireAuth, requireMinimumRole("owner"), async (req, res) => {
  try {
    const businessId = (req as any).businessId as string;
    if (businessId === DEMO_BUSINESS_ID) {
      res.status(403).json({ error: "The demo account cannot change plans" });
      return;
    }
    const plan = (req.body as { plan?: string } | undefined)?.plan;
    if (plan !== "free" && plan !== "business") {
      res.status(400).json({ error: "Plan must be free or business" });
      return;
    }
    if (isScaleBillingLive()) {
      // Once billing is live, joining ANY paid plan — Starter or Scale, first
      // selection or a downgrade — must go through checkout rather than this
      // free self-selection path. Closes the gap where Starter could always
      // be self-selected for R0 even after it became a chargeable plan.
      res.status(400).json({
        error: `${getPlan(plan).name} now requires checkout — billing started on ${SCALE_BILLING_START_LABEL}.`,
      });
      return;
    }
    const business = await db.query.businessesTable.findFirst({
      where: eq(businessesTable.id, businessId),
    });
    if (!business) {
      res.status(404).json({ error: "Business not found" });
      return;
    }
    await db
      .update(businessesTable)
      .set({
        plan,
        // "trial" marks a pre-billing Scale enrolment (no charge yet); Free is
        // simply active.
        subscriptionStatus: plan === "business" ? "trial" : "active",
      })
      .where(eq(businessesTable.id, businessId));
    await db.insert(auditLogsTable).values({
      id: generateId(),
      businessId,
      userId: (req as any).userId ?? null,
      action: "SELECT_PLAN",
      entityType: "business",
      entityId: businessId,
      metadata: { previousPlan: business.plan, newPlan: plan, charged: false },
    });
    res.json({ plan, charged: false });
  } catch (err) {
    res.status(500).json({ error: "Could not update plan" });
  }
});

router.delete("/business", requireAuth, requireMinimumRole("owner"), async (req, res) => {
  const businessId = (req as any).businessId as string;

  if (businessId === DEMO_BUSINESS_ID) {
    res.status(403).json({ error: "Demo accounts cannot be deleted" });
    return;
  }

  try {
    await db.transaction(async (tx) => {
      // Order matters - no ON DELETE CASCADE in the schema, so we peel from
      // the leaves of the FK graph upward.
      const orderIds = (
        await tx
          .select({ id: ordersTable.id })
          .from(ordersTable)
          .where(eq(ordersTable.businessId, businessId))
      ).map((r) => r.id);

      if (orderIds.length > 0) {
        await tx
          .delete(trackingEventsTable)
          .where(inArray(trackingEventsTable.orderId, orderIds));
        await tx
          .delete(emailNotificationsTable)
          .where(inArray(emailNotificationsTable.orderId, orderIds));
        await tx
          .delete(smsNotificationsTable)
          .where(inArray(smsNotificationsTable.orderId, orderIds));
      }

      // Launch-prep foundation tables also reference this business/its orders.
      // notification_deliveries -> notification_events -> orders, so peel the
      // deliveries first (scoped via this business's event ids), then events.
      const eventIds = (
        await tx
          .select({ id: notificationEventsTable.id })
          .from(notificationEventsTable)
          .where(eq(notificationEventsTable.businessId, businessId))
      ).map((r) => r.id);
      if (eventIds.length > 0) {
        await tx
          .delete(notificationDeliveriesTable)
          .where(inArray(notificationDeliveriesTable.eventId, eventIds));
      }
      await tx
        .delete(notificationEventsTable)
        .where(eq(notificationEventsTable.businessId, businessId));
      // call_records references orders.id, so it must go before orders.
      await tx
        .delete(callRecordsTable)
        .where(eq(callRecordsTable.businessId, businessId));
      await tx
        .delete(callUsageTable)
        .where(eq(callUsageTable.businessId, businessId));
      await tx
        .delete(jobCostsTable)
        .where(eq(jobCostsTable.businessId, businessId));
      await tx
        .delete(apiKeysTable)
        .where(eq(apiKeysTable.businessId, businessId));
      await tx
        .delete(billingEventsTable)
        .where(eq(billingEventsTable.businessId, businessId));

      const quoteIds = (await tx.select({ id: quotesTable.id }).from(quotesTable).where(eq(quotesTable.businessId, businessId))).map(row => row.id);
      if (quoteIds.length) {
        await tx.delete(quoteLineItemsTable).where(inArray(quoteLineItemsTable.quoteId, quoteIds));
        await tx.delete(quoteRevisionsTable).where(inArray(quoteRevisionsTable.quoteId, quoteIds));
      }
      await tx.delete(quoteEventsTable).where(eq(quoteEventsTable.businessId, businessId));
      await tx.delete(quotesTable).where(eq(quotesTable.businessId, businessId));
      await tx.delete(quoteRequestsTable).where(eq(quoteRequestsTable.businessId, businessId));
      await tx.delete(inboundEmailMessagesTable).where(eq(inboundEmailMessagesTable.businessId, businessId));
      await tx.delete(workspaceEmailConnectionsTable).where(eq(workspaceEmailConnectionsTable.businessId, businessId));

      // orders and invoices reference each other in a cycle in the production
      // schema: orders.invoice_id -> invoices.id AND invoices.order_id ->
      // orders.id, neither DEFERRABLE. No delete order can satisfy both, so
      // break the cycle first by nulling orders.invoice_id, then delete
      // invoices (also clears its FKs to businesses.id and customers.id), then
      // delete orders. (invoice_id is nullable; the FK is only added at the
      // migration/DB level and isn't declared in the Drizzle schema.)
      await tx
        .update(ordersTable)
        .set({ invoiceId: null })
        .where(eq(ordersTable.businessId, businessId));
      await tx.delete(invoicesTable).where(eq(invoicesTable.businessId, businessId));

      await tx.delete(ordersTable).where(eq(ordersTable.businessId, businessId));
      await tx.delete(customersTable).where(eq(customersTable.businessId, businessId));
      await tx.delete(auditLogsTable).where(eq(auditLogsTable.businessId, businessId));
      await tx.delete(usersTable).where(eq(usersTable.businessId, businessId));
      await tx.delete(businessesTable).where(eq(businessesTable.id, businessId));
    });

    res.clearCookie(SESSION_COOKIE, { ...sessionCookieOptions(), maxAge: 0 });
    res.status(204).end();
  } catch (err) {
    req.log.error({ err }, "Failed to delete business");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
import { workspaceEmailConnectionsTable, inboundEmailMessagesTable, quoteRequestsTable, quotesTable, quoteEventsTable, quoteLineItemsTable, quoteRevisionsTable } from "@workspace/db";

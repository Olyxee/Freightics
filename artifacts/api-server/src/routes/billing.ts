import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, businessesTable, billingEventsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  isValidPlanId,
  isScaleBillingLive,
  SCALE_BILLING_START_LABEL,
  getPlan,
} from "@workspace/plans";
import { requireAuth, requireMinimumRole } from "../lib/auth";
import { generateId } from "../lib/id";
import { logger } from "../lib/logger";
import { getAllowedOrigins } from "../lib/env";
import {
  isBillingEnabled,
  initializeTransaction,
  verifyTransaction,
  verifyWebhookSignature,
  planAmountMinor,
  disableSubscription,
  fetchSubscriptionEmailToken,
} from "../lib/paystack";
import { lapsedEntitlementChanges } from "../lib/subscription-lifecycle";
// ─── Paystack billing backend ────────────────────────────────────────────────
// Mounted only when isBillingEnabled(): sk_test_ key + ENABLE_TEST_BILLING=1
// (test mode) or sk_live_ key + ENABLE_LIVE_BILLING=1 (live mode). Every route
// no-ops with 503 otherwise, so environments without the explicit opt-in never
// expose billing endpoints.

const router: IRouter = Router();

// Gate the whole router. Keeps billing entirely absent unless a mode is on.
router.use("/billing", (_req: Request, res: Response, next: NextFunction) => {
  if (!isBillingEnabled()) {
    res.status(503).json({ error: "Billing is not enabled" });
    return;
  }
  next();
});

const InitBody = z.object({
  plan: z.string().refine(isValidPlanId, "Unknown plan"),
});

// Shared activation rules for initialize, verify, AND the webhook: only an
// active paid plan may be charged/activated, and never before the billing
// start date.
//
// "beta" is never purchasable (it's the default unbilled state, not a plan a
// business selects). Every other valid, active plan — including "free"
// (Starter, R89/month) — can be charged.
//
// OPEN QUESTION (flagged, not resolved here): the date gate below is
// `isScaleBillingLive()` / `SCALE_BILLING_START`, which is named and
// documented (lib/plans/src/index.ts) specifically for the Scale tier's 30
// September 2026 start. There is no separate "Starter billing start" date
// anywhere in the codebase, so this reuses the same gate for Starter rather
// than guessing a different rule. If Starter should actually be chargeable
// immediately (or on a different date), a dedicated constant should replace
// this reuse — confirm with product before relying on it.
function isPlanActivatable(planId: string): boolean {
  if (!isValidPlanId(planId) || planId === "beta") return false;
  if (getPlan(planId).active === false) return false;
  return isScaleBillingLive();
}
// All billing is in ZAR. A payment only counts for a plan when its currency is
// ZAR and its amount (minor units) is present and exactly the plan price.
// Missing values are treated as a mismatch, never as "skip the check".
const BILLING_CURRENCY = "ZAR";

function paymentMatchesPlan(
  planId: string,
  amount: unknown,
  currency: unknown,
): boolean {
  if (!isValidPlanId(planId)) return false;
  if (typeof amount !== "number" || !Number.isFinite(amount)) return false;
  if (typeof currency !== "string" || currency.trim().toUpperCase() !== BILLING_CURRENCY) {
    return false;
  }
  return amount === planAmountMinor(planId);
}

// Resolves the Paystack recurring plan code for a purchasable plan.
// These codes are environment-specific: test plans for sandbox and live plans
// for production. They are identifiers, not secrets.
function getPaystackPlanCode(planId: string): string | undefined {
  if (planId === "free") {
    return process.env.PAYSTACK_STARTER_PLAN_CODE;
  }

  if (planId === "business") {
    return process.env.PAYSTACK_SCALE_PLAN_CODE;
  }

  return undefined;
}

// Returns the current monthly billing period. The first successful charge
// starts the period; recurring renewal events will advance it later.
function getNextMonthlyPeriod(now: Date = new Date()): {
  periodStart: Date;
  periodEnd: Date;
} {
  const periodStart = now;
  const periodEnd = new Date(now);

  periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);

  return { periodStart, periodEnd };
}
// Trusted base URL for the post-payment redirect. Honours the request Origin
// only when it appears in the env-configured allowlist; otherwise falls back
// to PUBLIC_APP_URL (or the hosted admin app) so a manipulated header can
// never send a paying customer to an untrusted domain.
function trustedCallbackBase(req: Request): string {
  const fallback = (
    process.env.PUBLIC_APP_URL || "https://freightics.olyxee.com"
  ).replace(/\/$/, "");
  const origin = req.get("origin");
  if (!origin) return fallback;
  const allowed = getAllowedOrigins();
  if (allowed === true) return origin;
  return allowed.includes(origin) ? origin : fallback;
}

// Start a checkout for the selected paid plan. Returns the Paystack
// authorization URL the frontend redirects the user to.
router.post("/billing/initialize", requireAuth, requireMinimumRole("owner"), async (req: Request, res: Response) => {
  try {
    const businessId = (req as any).businessId as string;
    const parse = InitBody.safeParse(req.body);
    if (!parse.success) {
      res.status(400).json({ error: "Invalid input", details: parse.error.issues });
      return;
    }
    const planId = parse.data.plan;
    if (
      !isValidPlanId(planId) ||
      planId === "beta" ||
      getPlan(planId).active === false
    ) {
      res.status(400).json({ error: "Plan is not purchasable" });
      return;
    }
    // Rollout period: businesses may join a paid plan, but no subscription
    // charge may be processed before the billing start date. See the
    // OPEN QUESTION note on isPlanActivatable() above — this date is
    // Scale-specific in name/docs and is being reused for Starter for now.
    if (!isScaleBillingLive()) {
      res.status(400).json({
        error: `Billing for this plan begins on ${SCALE_BILLING_START_LABEL}. No charge can be processed before then.`,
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
    const reference = `olyxee_${businessId}_${Date.now()}`;
    // Send the buyer back to the admin app's callback page after payment, which
    // re-verifies the transaction server-side before activating. The callback
    // base must be a TRUSTED origin: we only honour the request's Origin header
    // when it is in the configured CORS allowlist; otherwise we fall back to
    // the configured app URL. Never derive it from spoofable Host headers.
    const callbackUrl = `${trustedCallbackBase(req)}/billing/callback`;
    // New agreements use explicitly provisioned price-versioned plans.
    // Legacy environment mappings remain intact for existing subscriptions.
    const planCode = planId === "free" ? process.env.PAYSTACK_STARTER_99_PLAN_CODE : process.env.PAYSTACK_BUSINESS_399_PLAN_CODE;

if (!planCode) {
  res.status(503).json({
    error: "Recurring billing is not configured for this plan",
  });
  return;
}

const init = await initializeTransaction({
  email: business.supportEmail || `billing+${businessId}@olyxee.com`,
  amountMinor: planAmountMinor(planId),
  reference,
  callbackUrl,
  planCode,
  metadata: { businessId, plan: planId },
});
    res.json({ authorizationUrl: init.authorizationUrl, reference: init.reference });
  } catch (err) {
    logger.error({ err }, "Billing initialize failed");
    res.status(502).json({ error: "Could not start checkout" });
  }
});

// Verify a completed transaction and activate the plan. Idempotent via the
// billing_events dedupe ledger so a double-verify can't double-activate.
router.get("/billing/verify/:reference", requireAuth, requireMinimumRole("owner"), async (req: Request, res: Response) => {
  try {
    const businessId = (req as any).businessId as string;
    const reference = req.params.reference as string;
    const result = await verifyTransaction(reference);
    if (result.status !== "success") {
      res.json({ status: result.status, activated: false });
      return;
    }
    const metaBusiness = (result.metadata?.businessId as string | undefined) ?? businessId;
    const metaPlan = result.metadata?.plan as string | undefined;
    if (metaBusiness !== businessId || !metaPlan || !isValidPlanId(metaPlan)) {
      res.status(400).json({ error: "Transaction does not match this business" });
      return;
    }
    // Lifecycle integrity: never activate a retired tier, and never activate a
    // paid subscription before the billing start date — the same rules the
    // initialize endpoint enforces must hold on verification too, or a stale/
    // pre-created transaction could bypass them.
    if (!isPlanActivatable(metaPlan)) {
      res.status(400).json({ error: "Plan cannot be activated" });
      return;
    }
    // Integrity: the amount actually paid must match the plan's price. Prevents
    // activating a paid plan off a cheaper/mismatched transaction whose metadata
    // happens to name that plan.
    if (!paymentMatchesPlan(metaPlan, result.amountMinor, result.currency)) {
      res.status(400).json({ error: "Transaction amount or currency does not match plan" });
      return;
    }
    // Computed per request: a module-level value would be frozen at cold start.
    const { periodStart, periodEnd } = getNextMonthlyPeriod();
   const activated = await activatePlan({
  dedupeKey: `paystack:charge.success:${reference}`,
  eventType: "transaction.verify",
  reference,
  businessId,
  plan: metaPlan,
  customerCode: result.customerCode,
  subscriptionCode: null,
  periodStart,
  periodEnd,
});
    res.json({ status: result.status, activated });
  } catch (err) {
    logger.error({ err }, "Billing verify failed");
    res.status(502).json({ error: "Could not verify transaction" });
  }
});

// Paystack server-to-server webhook. Unauthenticated but signature-verified
// against the raw body. Mounted with express.raw at the app level.
//
// Reliability rule: process the event BEFORE returning 200. Paystack retries
// non-2xx deliveries, so returning 200 before activation would prevent retries
// if the database update or another transient operation fails.
router.post("/billing/webhook", async (req: Request, res: Response) => {
  const signature = req.header("x-paystack-signature");
  const timestampedSignature = req.header("paystack-signature");
  const raw = (req as any).rawBody as Buffer | undefined;

  if (!raw || !verifyWebhookSignature(raw, signature, timestampedSignature)) {
    res.status(401).json({ error: "Invalid signature" });
    return;
  }

  let event: any;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    res.status(400).json({ error: "Invalid payload" });
    return;
  }

  // Subscription lifecycle events (renewal, failure, cancellation). Same
  // reliability rule: a thrown error returns 500 so Paystack retries.
  if (SUBSCRIPTION_EVENTS.has(event?.event)) {
    try {
      const outcome = await handleSubscriptionEvent(event.event, event.data ?? {});
      res.status(200).json({ received: true, ...outcome });
    } catch (err) {
      logger.error(
        { err, event: event.event },
        "Paystack subscription webhook processing failed; allowing retry",
      );
      res.status(500).json({ error: "Webhook processing failed" });
    }
    return;
  }

  // Only successful charges activate a plan. Other event types are accepted
  // and acknowledged without action.
  if (event?.event !== "charge.success") {
    res.status(200).json({ received: true, processed: false });
    return;
  }

  const data = event.data ?? {};
  const businessId = data.metadata?.businessId as string | undefined;
  const plan = data.metadata?.plan as string | undefined;
  const reference = data.reference as string | undefined;
  const amount = typeof data.amount === "number" ? data.amount : undefined;

  // A charge.success event without a usable reference cannot be safely
  // deduplicated or verified. Reject it so Paystack can retry or the issue can
  // be investigated; do not silently acknowledge an unusable payment event.
  if (!reference) {
    logger.warn({ event }, "Paystack charge.success webhook missing reference");
    res.status(400).json({ error: "Missing transaction reference" });
    return;
  }

  // Recurring subscription charges carry the plan but not our checkout
  // metadata. Renewal is applied from the matching invoice.update event, so
  // acknowledge these instead of rejecting them into Paystack's retry loop.
  if (!businessId && !plan && planCodeOf(data)) {
    logger.info(
      { reference },
      "Paystack recurring charge.success acknowledged; renewal handled via invoice.update",
    );
    res.status(200).json({ received: true, processed: false });
    return;
  }

  if (!businessId || !plan) {
    logger.warn(
      { reference, businessId, plan },
      "Paystack charge.success webhook missing required metadata",
    );
    res.status(400).json({ error: "Missing billing metadata" });
    return;
  }

  if (
    !isValidPlanId(plan) ||
    !isPlanActivatable(plan) ||
    !paymentMatchesPlan(plan, amount, data.currency)
  ) {
    logger.warn(
      { reference, businessId, plan, amount, currency: data.currency },
      "Paystack charge.success webhook failed validation",
    );
    res.status(400).json({ error: "Payment does not match an activatable plan" });
    return;
  }

  try {
    const { periodStart, periodEnd } = getNextMonthlyPeriod();
    const activated = await activatePlan({
  // Canonical idempotency key: one successful transaction must activate
  // only once, regardless of whether it arrives via webhook, verification,
  // or a duplicate/retried webhook delivery.
  dedupeKey: `paystack:charge.success:${reference}`,
  eventType: event.event,
  reference,
  businessId,
  plan,
  customerCode: data.customer?.customer_code ?? null,
  subscriptionCode:
    data.subscription?.subscription_code ??
    data.subscription_code ??
    null,
  periodStart,
  periodEnd,
});

    res.status(200).json({
      received: true,
      processed: true,
      activated,
    });
  } catch (err) {
    // Transient failure: do NOT return 200. Paystack will retry the delivery.
    logger.error(
      { err, reference, businessId, plan },
      "Paystack webhook processing failed; allowing retry",
    );
    res.status(500).json({ error: "Webhook processing failed" });
  }
});

interface ActivateParams {
  dedupeKey: string;
  eventType: string;
  reference: string | null;
  businessId: string;
  plan: string;
  customerCode: string | null;
  subscriptionCode: string | null;
  periodStart: Date;
  periodEnd: Date;
}

// True for a PostgreSQL unique violation (23505). Drizzle wraps driver errors
// in DrizzleQueryError, which carries no `code` itself; the pg error is on
// `cause`, so walk the chain (same approach as lib/id.ts isPrefixConflict).
function isUniqueViolation(err: unknown): boolean {
  let cur = err as { code?: unknown; cause?: unknown } | undefined;
  for (let i = 0; i < 6 && cur; i++) {
    if (cur.code === "23505") return true;
    cur = cur.cause as typeof cur;
  }
  return false;
}

// Records the billing event (unique dedupeKey) and flips the business to the
// paid plan. Returns false if this event was already processed.
//
// The dedupe row and the business update are ONE transaction: if the update
// fails, the dedupe row is rolled back too, so Paystack's retry (or the next
// verify) activates the plan instead of being mistaken for a duplicate.
async function activatePlan(p: ActivateParams): Promise<boolean> {
  // A customer who changes plan ends up with a second Paystack subscription.
  // The one this activation replaces must be switched off, or they are billed
  // for both every month. Decided from the state before this activation.
  const previous = await db.query.businessesTable.findFirst({
    where: eq(businessesTable.id, p.businessId),
  });
  const oldCode = previous?.billingSubscriptionCode ?? null;
  const supersede =
    oldCode && oldCode !== p.subscriptionCode && !(await isSubscriptionEnded(oldCode))
      ? { code: oldCode, token: previous?.billingEmailToken ?? null }
      : null;

  try {
    await db.transaction(async (tx) => {
      await tx.insert(billingEventsTable).values({
        id: generateId(),
        dedupeKey: p.dedupeKey,
        eventType: p.eventType,
        reference: p.reference,
        businessId: p.businessId,
      });
      if (supersede) {
        // Paystack answers a disable with subscription.disable / not_renew
        // events for the OLD code. Pre-recording them makes those deliveries
        // duplicates, so they cannot cancel the plan that was just paid for.
        for (const type of ["subscription.disable", "subscription.not_renew"]) {
          await tx
            .insert(billingEventsTable)
            .values({
              id: generateId(),
              dedupeKey: `paystack:${type}:${supersede.code}`,
              eventType: "subscription.superseded",
              reference: p.reference,
              businessId: p.businessId,
            })
            .onConflictDoNothing();
        }
      }
      await tx
        .update(businessesTable)
    .set({
      plan: p.plan as "beta" | "free" | "pro" | "business",
      subscriptionStatus: "active",
      billingCustomerCode: p.customerCode,
      // Only overwrite with a real code. The initial plan charge often has no
      // subscription code; subscription.create links it, and must not be
      // wiped if it arrives before this activation.
      ...(p.subscriptionCode
        ? { billingSubscriptionCode: p.subscriptionCode }
        : supersede
          ? { billingSubscriptionCode: null }
          : {}),
      // The old subscription's token must not linger against the new plan.
      ...(supersede ? { billingEmailToken: null } : {}),
      // A new paid activation clears any earlier cancellation.
      cancelAtPeriodEnd: false,
      subscriptionCancelledAt: null,
      currentPeriodStart: p.periodStart,
      currentPeriodEnd: p.periodEnd,
    })
        .where(eq(businessesTable.id, p.businessId));
    });
  } catch (err) {
    // Already processed (by the webhook, a webhook retry, or an earlier
    // verify): the unique dedupe key rejected the insert.
    if (isUniqueViolation(err)) return false;
    throw err;
  }

  if (supersede) await disableSupersededSubscription(p.businessId, supersede);
  return true;
}

// Best effort and never throws: the customer has already paid and the plan is
// active, so a Paystack outage must not fail the activation. A failure is
// logged loudly because the old subscription then needs cancelling by hand.
async function disableSupersededSubscription(
  businessId: string,
  old: { code: string; token: string | null },
): Promise<void> {
  try {
    const token = old.token ?? (await fetchSubscriptionEmailToken(old.code));
    if (!token) throw new Error("no email token available for the subscription");
    await disableSubscription(old.code, token);
    logger.info({ businessId, subscriptionCode: old.code }, "Disabled superseded Paystack subscription");
  } catch (err) {
    logger.error(
      { err, businessId, subscriptionCode: old.code },
      "SUPERSEDED_SUBSCRIPTION_NOT_DISABLED: cancel this Paystack subscription manually or the customer is billed twice",
    );
  }
}

// ─── Subscription lifecycle (Paystack webhooks) ──────────────────────────────
// Payload fields are read defensively: Paystack's samples and third-party
// references disagree on nesting (e.g. data.subscription_code vs
// data.subscription.subscription_code), so both locations are accepted. An
// event that cannot be matched to exactly one business is acknowledged with
// processed:false and logged; it never changes any plan.

const SUBSCRIPTION_EVENTS = new Set([
  "subscription.create",
  "subscription.not_renew",
  "subscription.disable",
  "invoice.payment_failed",
  "invoice.update",
]);

type Business = typeof businessesTable.$inferSelect;
type BusinessChanges = Partial<typeof businessesTable.$inferInsert>;

export interface SubscriptionOutcome {
  processed: boolean;
  changed?: boolean;
  duplicate?: boolean;
  reason?: string;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function dateOf(v: unknown): Date | null {
  if (typeof v !== "string" && !(v instanceof Date)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function subscriptionCodeOf(d: any): string | null {
  return str(d?.subscription_code) ?? str(d?.subscription?.subscription_code);
}

function planCodeOf(d: any): string | null {
  return str(d?.plan?.plan_code) ?? str(d?.subscription?.plan?.plan_code);
}

function customerCodeOf(d: any): string | null {
  return str(d?.customer?.customer_code);
}

// Has this subscription code already been cancelled or set to not renew?
async function isSubscriptionEnded(code: string): Promise<boolean> {
  const rows = await Promise.all(
    ["subscription.not_renew", "subscription.disable"].map((type) =>
      db.query.billingEventsTable.findFirst({
        where: eq(billingEventsTable.dedupeKey, `paystack:${type}:${code}`),
      }),
    ),
  );
  return rows.some(Boolean);
}

// Finds the one business an event belongs to.
//   1. Exact match on the stored Paystack subscription code.
//   2. Otherwise by customer code, only if exactly one business has it, that
//      business is not linked to a DIFFERENT live subscription, and the event's
//      plan code (when present, or when required) is the code configured for
//      the business's current plan.
async function findSubscriptionBusiness(
  data: any,
  opts: { requirePlanCode: boolean; allowReplacingEndedCode?: boolean },
): Promise<{ business: Business } | { business: null; reason: string }> {
  const subCode = subscriptionCodeOf(data);
  if (subCode) {
    const byCode = await db.query.businessesTable.findFirst({
      where: eq(businessesTable.billingSubscriptionCode, subCode),
    });
    if (byCode) return { business: byCode };
  }

  const customerCode = customerCodeOf(data);
  if (!customerCode) {
    return { business: null, reason: "no matching subscription or customer code" };
  }
  const candidates = await db.query.businessesTable.findMany({
    where: eq(businessesTable.billingCustomerCode, customerCode),
  });
  if (candidates.length !== 1) {
    return {
      business: null,
      reason: candidates.length === 0 ? "unknown customer" : "customer matches several businesses",
    };
  }
  const business = candidates[0]!;

  const storedCode = business.billingSubscriptionCode;
  if (storedCode && subCode && storedCode !== subCode) {
    // Linked to another subscription. Only subscription.create may replace it,
    // and only once that other subscription has ended.
    if (!opts.allowReplacingEndedCode || !(await isSubscriptionEnded(storedCode))) {
      return { business: null, reason: "business is linked to a different subscription" };
    }
  }

  const planCode = planCodeOf(data);
  const expected = getPaystackPlanCode(business.plan);
  if (planCode) {
    if (!expected || planCode !== expected) {
      return { business: null, reason: "plan code does not match the business's plan" };
    }
  } else if (opts.requirePlanCode) {
    return { business: null, reason: "no plan code to confirm the customer match" };
  }
  return { business };
}

// Records the event (unique dedupe key) and applies the business changes in
// ONE transaction, so a failed update rolls back the dedupe row and Paystack's
// retry is processed instead of being mistaken for a duplicate.
//
// Optimistic concurrency: the update only applies if the business still has
// the plan / status / cancellation state the decision was based on. If a
// concurrent change (e.g. a re-purchase) got there first, the whole event is
// rolled back and a retryable error is thrown, so Paystack redelivers it and
// it is re-evaluated against the current state.
class ConcurrentBusinessChange extends Error {
  constructor(businessId: string) {
    super(`Business ${businessId} changed while a billing event was being applied`);
    this.name = "ConcurrentBusinessChange";
  }
}

async function applyBillingEvent(params: {
  dedupeKey: string;
  eventType: string;
  reference: string | null;
  business: Business;
  changes: BusinessChanges | null;
}): Promise<boolean> {
  const b = params.business;
  try {
    await db.transaction(async (tx) => {
      await tx.insert(billingEventsTable).values({
        id: generateId(),
        dedupeKey: params.dedupeKey,
        eventType: params.eventType,
        reference: params.reference,
        businessId: b.id,
      });
      if (params.changes && Object.keys(params.changes).length > 0) {
        const updated = await tx
          .update(businessesTable)
          .set(params.changes)
          .where(
            and(
              eq(businessesTable.id, b.id),
              eq(businessesTable.plan, b.plan),
              eq(businessesTable.subscriptionStatus, b.subscriptionStatus),
              eq(businessesTable.cancelAtPeriodEnd, b.cancelAtPeriodEnd),
            ),
          )
          .returning({ id: businessesTable.id });
        if (updated.length === 0) throw new ConcurrentBusinessChange(b.id);
      }
    });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false;
    throw err;
  }
}

// Folds expiry into a change set: if the merged state has no paid time left,
// downgrade now rather than waiting for the next read.
function withExpiry(business: Business, changes: BusinessChanges, now: Date): BusinessChanges {
  const merged = { ...business, ...changes } as Business;
  const expiry = lapsedEntitlementChanges(merged, now);
  return expiry ? { ...changes, ...expiry } : changes;
}

async function handleSubscriptionEvent(
  eventType: string,
  data: any,
  now: Date = new Date(),
): Promise<SubscriptionOutcome> {
  const subCode = subscriptionCodeOf(data);

  if (eventType === "subscription.create") {
    if (!subCode) return skip(eventType, "missing subscription code");
    const match = await findSubscriptionBusiness(data, {
      requirePlanCode: true,
      allowReplacingEndedCode: true,
    });
    if (!match.business) return skip(eventType, match.reason, subCode);
    const b = match.business;
    const changes: BusinessChanges = { billingSubscriptionCode: subCode };
    const emailToken = str(data.email_token);
    if (emailToken) changes.billingEmailToken = emailToken;
    // Paystack's own next charge date is the end of the paid period.
    const next = dateOf(data.next_payment_date);
    if (next && b.subscriptionStatus === "active" && !b.cancelAtPeriodEnd) {
      changes.currentPeriodEnd = next;
    }
    return record(eventType, `paystack:subscription.create:${subCode}`, subCode, b, changes);
  }

  if (eventType === "subscription.not_renew") {
    if (!subCode) return skip(eventType, "missing subscription code");
    // Without an exact subscription-code match, the plan code must confirm it:
    // a customer can hold more than one Paystack subscription.
    const match = await findSubscriptionBusiness(data, { requirePlanCode: true });
    if (!match.business) return skip(eventType, match.reason, subCode);
    const b = match.business;
    if (b.subscriptionStatus === "cancelled") {
      // Already disabled; a late not_renew must not reopen anything.
      return record(eventType, `paystack:subscription.not_renew:${subCode}`, subCode, b, null);
    }
    const changes: BusinessChanges = {
      // Paid plan and "active" status are KEPT until current_period_end.
      cancelAtPeriodEnd: true,
      subscriptionCancelledAt: b.subscriptionCancelledAt ?? now,
      billingSubscriptionCode: subCode,
    };
    if (!b.currentPeriodEnd) {
      const next = dateOf(data.next_payment_date);
      if (next) changes.currentPeriodEnd = next;
    }
    return record(
      eventType,
      `paystack:subscription.not_renew:${subCode}`,
      subCode,
      b,
      withExpiry(b, changes, now),
    );
  }

  if (eventType === "subscription.disable") {
    if (!subCode) return skip(eventType, "missing subscription code");
    const match = await findSubscriptionBusiness(data, { requirePlanCode: true });
    if (!match.business) return skip(eventType, match.reason, subCode);
    const b = match.business;
    const changes: BusinessChanges = {
      subscriptionStatus: "cancelled",
      // Access continues to current_period_end if any paid time remains.
      cancelAtPeriodEnd: true,
      subscriptionCancelledAt: b.subscriptionCancelledAt ?? now,
      billingSubscriptionCode: subCode,
    };
    return record(
      eventType,
      `paystack:subscription.disable:${subCode}`,
      subCode,
      b,
      withExpiry(b, changes, now),
    );
  }

  if (eventType === "invoice.payment_failed") {
    const match = await findSubscriptionBusiness(data, { requirePlanCode: false });
    if (!match.business) return skip(eventType, match.reason, subCode);
    const b = match.business;
    // Scoped to the business: without an invoice code the fallback parts can
    // be identical across businesses, which would wrongly mark one business's
    // failure as a duplicate of another's.
    const invoiceKey =
      str(data.invoice_code) ??
      `${subCode ?? "nosub"}:${str(data.created_at) ?? str(String(data.id ?? "")) ?? "na"}`;
    const dedupeKey = `paystack:invoice.payment_failed:${b.id}:${invoiceKey}`;
    // Never touches the plan. Only an active subscription whose paid period
    // is due (or overdue) becomes past_due; a failure that predates a later
    // successful renewal (period end > 1 day away) is recorded, not applied.
    const due =
      !b.currentPeriodEnd || b.currentPeriodEnd.getTime() <= now.getTime() + 24 * 60 * 60 * 1000;
    const changes: BusinessChanges | null =
      b.subscriptionStatus === "active" && due ? { subscriptionStatus: "past_due" } : null;
    return record(eventType, dedupeKey, subCode ?? str(data.invoice_code), b, changes);
  }

  if (eventType === "invoice.update") {
    const paid = data?.paid === true || data?.paid === 1;
    if (!paid || str(data?.status) !== "success") {
      // Unpaid / informational invoice updates: acknowledged, no action.
      return { processed: false };
    }
    const invoiceKey = str(data.invoice_code) ?? str(data.transaction?.reference);
    if (!invoiceKey) return skip(eventType, "missing invoice code");
    // Extending paid access needs a confirmed match: subscription code, or a
    // customer match confirmed by the plan code.
    const match = await findSubscriptionBusiness(data, { requirePlanCode: !subCode });
    if (!match.business) return skip(eventType, match.reason, subCode);
    const b = match.business;
    const dedupeKey = `paystack:invoice.update:${invoiceKey}:paid`;
    if (!isValidPlanId(b.plan) || b.plan === "beta") {
      return record(eventType, dedupeKey, invoiceKey, b, null);
    }
    const currency = data.currency ?? data.transaction?.currency;
    if (!paymentMatchesPlan(b.plan, data.amount, currency)) {
      logger.warn(
        { businessId: b.id, amount: data.amount, currency, plan: b.plan },
        "Paystack invoice.update amount/currency missing or does not match plan; not extending access",
      );
      return record(eventType, dedupeKey, invoiceKey, b, null);
    }
    if (b.subscriptionStatus === "cancelled") {
      logger.warn(
        { businessId: b.id, subCode },
        "Paid invoice for a cancelled subscription; not re-granting access",
      );
      return record(eventType, dedupeKey, invoiceKey, b, null);
    }
    const changes: BusinessChanges = { subscriptionStatus: "active" };
    const periodStart = dateOf(data.period_start);
    if (periodStart) changes.currentPeriodStart = periodStart;
    const periodEnd = dateOf(data.subscription?.next_payment_date) ?? dateOf(data.period_end);
    if (periodEnd && (!b.currentPeriodEnd || periodEnd > b.currentPeriodEnd)) {
      changes.currentPeriodEnd = periodEnd;
    }
    return record(eventType, dedupeKey, invoiceKey, b, changes);
  }

  return { processed: false };
}

function skip(eventType: string, reason: string, subCode?: string | null): SubscriptionOutcome {
  logger.warn({ eventType, subCode, reason }, "Paystack subscription event not applied");
  return { processed: false, reason };
}

async function record(
  eventType: string,
  dedupeKey: string,
  reference: string | null,
  business: Business,
  changes: BusinessChanges | null,
): Promise<SubscriptionOutcome> {
  const applied = await applyBillingEvent({
    dedupeKey,
    eventType,
    reference,
    business,
    changes,
  });
  if (!applied) return { processed: true, changed: false, duplicate: true };
  return { processed: true, changed: Boolean(changes && Object.keys(changes).length > 0) };
}

export default router;

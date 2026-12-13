import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, businessesTable, billingEventsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  isValidPlanId,
  isScaleBillingLive,
  SCALE_BILLING_START_LABEL,
  getPlan,
} from "@workspace/plans";
import { requireAuth } from "../lib/auth";
import { generateId } from "../lib/id";
import { logger } from "../lib/logger";
import { getAllowedOrigins } from "../lib/env";
import {
  isBillingEnabled,
  initializeTransaction,
  verifyTransaction,
  verifyWebhookSignature,
  planAmountMinor,
} from "../lib/paystack";
const { periodStart, periodEnd } = getNextMonthlyPeriod();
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
router.post("/billing/initialize", requireAuth, async (req: Request, res: Response) => {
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
    const planCode = getPaystackPlanCode(planId);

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
router.get("/billing/verify/:reference", requireAuth, async (req: Request, res: Response) => {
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
    if (result.amountMinor !== planAmountMinor(metaPlan)) {
      res.status(400).json({ error: "Transaction amount does not match plan" });
      return;
    }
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
  const raw = (req as any).rawBody as Buffer | undefined;

  if (!raw || !verifyWebhookSignature(raw, signature)) {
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

  // Only successful charges activate a plan. Other event types are accepted
  // and acknowledged, but do not require subscription action today.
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
    amount !== planAmountMinor(plan)
  ) {
    logger.warn(
      { reference, businessId, plan, amount },
      "Paystack charge.success webhook failed validation",
    );
    res.status(400).json({ error: "Payment does not match an activatable plan" });
    return;
  }

  try {
    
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
async function activatePlan(p: ActivateParams): Promise<boolean> {
  try {
    await db.insert(billingEventsTable).values({
      id: generateId(),
      dedupeKey: p.dedupeKey,
      eventType: p.eventType,
      reference: p.reference,
      businessId: p.businessId,
    });
  } catch (err) {
    // Already processed (by the webhook, a webhook retry, or an earlier
    // verify): the unique dedupe key rejected the insert.
    if (isUniqueViolation(err)) return false;
    throw err;
  }

  await db
    .update(businessesTable)
    .set({
      plan: p.plan as "beta" | "free" | "pro" | "business",
      subscriptionStatus: "active",
      billingCustomerCode: p.customerCode,
      billingSubscriptionCode: p.subscriptionCode,
      currentPeriodStart: p.periodStart,
      currentPeriodEnd: p.periodEnd,
    })
    .where(eq(businessesTable.id, p.businessId));

  return true;
}

export default router;

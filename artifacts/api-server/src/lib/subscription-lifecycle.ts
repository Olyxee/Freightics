import { db, businessesTable, billingEventsTable } from "@workspace/db";
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { generateId } from "./id";
import { logger } from "./logger";

// ─── Subscription expiry ─────────────────────────────────────────────────────
// A cancelled (subscription.disable) or non-renewing (subscription.not_renew)
// subscription keeps its paid plan until the already-paid period ends
// (current_period_end). After that the business drops to Starter ("free").
//
// There is no scheduler in this deployment, so expiry is applied lazily:
// the Paystack webhook applies it when an event arrives after the period has
// ended, and GET /business applies it when the business is next loaded.

export interface ExpirableBusiness {
  id: string;
  plan: string;
  subscriptionStatus: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
}

export interface ExpiryChanges {
  plan: "free";
  subscriptionStatus: "cancelled";
  cancelAtPeriodEnd: false;
}

// Pure decision: the changes that end a lapsed entitlement, or null when the
// business still has paid access (or has nothing to expire).
export function lapsedEntitlementChanges(
  business: Pick<
    ExpirableBusiness,
    "plan" | "subscriptionStatus" | "cancelAtPeriodEnd" | "currentPeriodEnd"
  >,
  now: Date = new Date(),
): ExpiryChanges | null {
  if (business.plan === "beta") return null;
  const ending =
    business.subscriptionStatus === "cancelled" || business.cancelAtPeriodEnd;
  if (!ending) return null;
  const end = business.currentPeriodEnd;
  // Still inside the paid period: keep access.
  if (end && end.getTime() > now.getTime()) return null;
  // Already settled on Starter with nothing pending.
  if (
    business.plan === "free" &&
    business.subscriptionStatus === "cancelled" &&
    !business.cancelAtPeriodEnd
  ) {
    return null;
  }
  return { plan: "free", subscriptionStatus: "cancelled", cancelAtPeriodEnd: false };
}

// Applies expiry to a loaded business row if its paid period has lapsed.
// Returns the row as it should now be served. Never throws: a failed write is
// logged and the stored row is returned unchanged, so reads keep working.
export async function expireLapsedSubscription<T extends ExpirableBusiness>(
  business: T,
  now: Date = new Date(),
): Promise<T> {
  const changes = lapsedEntitlementChanges(business, now);
  if (!changes) return business;
  try {
    const expired = await db.transaction(async (tx) => {
      // Re-check "lapsed" atomically in the UPDATE itself. A concurrent
      // re-purchase (activatePlan) sets status "active", clears
      // cancel_at_period_end and moves current_period_end into the future, so
      // it no longer matches and is left untouched - even for the same plan.
      const updated = await tx
        .update(businessesTable)
        .set(changes)
        .where(
          and(
            eq(businessesTable.id, business.id),
            eq(businessesTable.plan, business.plan as "beta" | "free" | "pro" | "business"),
            or(
              eq(businessesTable.subscriptionStatus, "cancelled"),
              eq(businessesTable.cancelAtPeriodEnd, true),
            ),
            or(
              isNull(businessesTable.currentPeriodEnd),
              lte(businessesTable.currentPeriodEnd, now),
            ),
          ),
        )
        .returning({ id: businessesTable.id });
      if (updated.length === 0) return false;
      await tx
        .insert(billingEventsTable)
        .values({
          id: generateId(),
          dedupeKey: `subscription.expired:${business.id}:${
            business.currentPeriodEnd?.toISOString() ?? "no-period"
          }`,
          eventType: "subscription.expired",
          reference: null,
          businessId: business.id,
        })
        .onConflictDoNothing();
      return true;
    });
    if (!expired) {
      // State changed since it was read (e.g. re-purchased): nothing expired.
      return business;
    }
    logger.info(
      { businessId: business.id, previousPlan: business.plan },
      "Paid subscription period ended; downgraded to Starter",
    );
    return { ...business, ...changes };
  } catch (err) {
    logger.warn({ err, businessId: business.id }, "Failed to apply subscription expiry");
    return business;
  }
}

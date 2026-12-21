-- Paystack subscription cancellation sync (subscription.not_renew /
-- subscription.disable). Additive and idempotent.
ALTER TABLE "businesses"
ADD COLUMN IF NOT EXISTS "cancel_at_period_end" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "businesses"
ADD COLUMN IF NOT EXISTS "subscription_cancelled_at" timestamp;

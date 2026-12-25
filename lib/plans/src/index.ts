// Shared, framework-agnostic launch/plan configuration for the Order Loop
// launch-prep release. Imported by BOTH the API server and the admin frontend
// so the plan catalog, feature flags, and launch dates are defined once and
// never drift between pricing UI, badges, and (future) enforcement.
//
// IMPORTANT: feature flags gate capabilities that have not been released.
// Keep unfinished features false until they are fully built and verified.

// ─── Plan catalog ────────────────────────────────────────────────────────────
// `null` limits mean "unlimited". `beta` is the current plan for every existing
// user and enforces no limits. The public catalog is Free + Scale; `pro`
// (Growth) is retired from display but the ID stays valid because it is baked
// into the DB enum and generated API types.

export type PlanId = "beta" | "free" | "pro" | "business";

export interface PlanConfig {
  name: string;
  price: number;
  active?: boolean;
  enforceLimits?: boolean;
  orderLimit?: number | null;
  customerLimit?: number | null;
  emailLimit?: number | null;
  smsLimit?: number | null;
  callMinutesLimit?: number | null;
  advancedCustomization?: boolean;
  removeOlyxeeBranding?: boolean;
  apiAccess?: boolean;
  automatedCallCentre?: boolean;
  availableFrom?: string;
  // Short positioning line shown under the plan name on pricing surfaces.
  tagline?: string;
  // Marketing bullet list shown on the pricing/upgrade surfaces. Source of truth
  // for what each tier advertises so the copy never drifts between pages.
  features?: string[];
  // Capabilities advertised for the tier that are NOT released yet. Pricing
  // surfaces must render these with a "Coming Soon" marker, never as available.
  comingSoon?: string[];
}

export const plans: Record<PlanId, PlanConfig> = {
  beta: {
    // Beta is simply Starter made free during the launch period: same feature
    // set and the same monthly status-update allowance (100), just R0. Its
    // emailLimit therefore matches Starter's so the send-time cap is identical.
    name: "BETA",
    price: 0,
    active: true,
    enforceLimits: false,
    emailLimit: 100,
    smsLimit: null,
  },

  free: {
    // Entry tier "Starter". Free for everyone during beta; R89/month once
    // billing starts. Plan id stays "free" (DB enum + generated types); only
    // the label/price/copy change. The core system for running freight jobs.
    name: "Starter",
    price: 99,
    orderLimit: null,
    emailLimit: 100,
    smsLimit: null,
    advancedCustomization: false,
    removeOlyxeeBranding: false,
    tagline: "Freight operations with manual payment confirmation.",
    features: ["Customer management", "RFQ and quotation preparation", "Manual payment confirmation", "Air and sea shipment management", "Public shipment tracking", "Customer notifications (provider setup required)", "Job costing and profitability", "Dashboard and financial reporting"],
    comingSoon: ["Intelligent duplicate detection", "RFQ email ingestion", "Quotation delivery and interactive customer responses", "Automatic shipment creation on acceptance", "Automatic invoice generation and delivery"],
  },

  // Retired tier — kept only because the `pro` ID exists in the DB enum and
  // generated API types. Not shown on any pricing surface.
  pro: {
    name: "Growth",
    price: 89,
    active: false,
    orderLimit: 300,
    emailLimit: null,
    smsLimit: null,
    advancedCustomization: true,
    removeOlyxeeBranding: true,
    features: [],
  },

  business: {
    name: "Business",
    // R999/month. Free for everyone during beta; this price only starts being
    // charged on SCALE_BILLING_START (30 September 2026). `price` is the single
    // source of truth for both the pricing UI and the Paystack charge amount
    // (planAmountMinor = price * 100).
    price: 399,
    orderLimit: null,
    emailLimit: 500,
    smsLimit: null,
    callMinutesLimit: 0,
    advancedCustomization: true,
    removeOlyxeeBranding: true,
    apiAccess: false,
    automatedCallCentre: true,
    availableFrom: "2026-09-30",
    tagline: "Freight operations with automated payment collection and reconciliation.",
    features: ["Everything in Starter", "Payment processing fees charged separately"],
    comingSoon: ["Secure online invoice payment links", "Paystack Hosted Checkout", "Settlement to your verified business bank account", "Automatic payment verification and reconciliation", "Payment confirmation notifications", "Online transaction history", "Deposit and outstanding balance collection", "Team invitations with access limited by role"],
  },
} satisfies Record<PlanId, PlanConfig>;

export type Plans = typeof plans;

export const enterprisePlan = { name: "Enterprise", price: null, action: "Contact Sales", features: ["Everything in Business", "Custom integrations", "Advanced access controls", "Custom operational workflows", "Dedicated onboarding and support", "Customised reporting and analytics"] } as const;

// Eligibility is separate from readiness: payments remain unavailable until
// settlement routing and the implementation have been approved and verified.
export function canUseOnlineInvoicePayments(plan: PlanId): boolean {
  return plan === "business" && onlineInvoicePaymentsReady;
}
export const onlineInvoicePaymentsReady: boolean = false;

export function getPlan(id: PlanId): PlanConfig {
  return plans[id];
}

export function isValidPlanId(id: string): id is PlanId {
  return id === "beta" || id === "free" || id === "pro" || id === "business";
}

// The subscription lifecycle states persisted on a business.
export type SubscriptionStatus =
  | "beta"
  | "trial"
  | "active"
  | "past_due"
  | "cancelled";

// ─── Feature flags ───────────────────────────────────────────────────────────
// Every unfinished route, component, service, background job, or migration MUST
// check the relevant flag and no-op / hide when it is false.

export const featureFlags = {
  // SMS lifecycle notifications are released for every plan; provider
  // credentials are configured per deployment environment.
  smsNotifications: true,
  subscriptionBilling: false,
  planEnforcement: false,
  businessBranding: false,
  customTemplates: false,
  publicApi: false,
  automatedCallCentre: false,
  existingUserTrial: false,
} as const;

export type FeatureFlag = keyof typeof featureFlags;

export function isFeatureEnabled(flag: FeatureFlag): boolean {
  return Boolean(featureFlags[flag]);
}

// ─── Launch + trial dates ────────────────────────────────────────────────────

export const orderLoopLaunch = {
  launchDate: "2026-08-20T00:00:00+02:00",
  trialStartDate: "2026-08-20T00:00:00+02:00",
  trialEndDate: "2026-08-26T23:59:59+02:00",
} as const;

// Convenience: pricing pages / countdown labels.
export const LAUNCH_LABEL = "20 August 2026";
export const TRIAL_LABEL = "20–26 August 2026";

// ─── Scale billing start ─────────────────────────────────────────────────────
// Businesses may see and join Scale during the rollout period, but NO
// subscription charge may be processed before this date. Backend billing
// endpoints and every UI surface that shows the Scale price must use these.

export const SCALE_BILLING_START = "2026-09-30T00:00:00+02:00";
export const SCALE_BILLING_START_LABEL = "30 September 2026";

export function isScaleBillingLive(now: Date = new Date()): boolean {
  return now.getTime() >= new Date(SCALE_BILLING_START).getTime();
}

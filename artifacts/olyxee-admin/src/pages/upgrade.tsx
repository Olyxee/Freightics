import { Fragment, useState } from "react";
import { useLocation } from "wouter";
import {
  ArrowRight,
  ArrowLeft,
  ArrowUpCircle,
  AlertTriangle,
  BarChart3,
  Bell,
  Check,
  ChevronDown,
  ClipboardCheck,
  Clock,
  FileSearch,
  FileText,
  LifeBuoy,
  Loader2,
  Mail,
  MapPin,
  MessageCircle,
  MessagesSquare,
  Minus,
  Package,
  Palette,
  PhoneCall,
  Ship,
  Sparkles,
  Star,
  Truck,
  Users,
  CreditCard,
  ReceiptText,
  Wallet,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import { useBusiness } from "@/hooks/use-supabase-queries";
import { apiFetch, ApiError } from "@/lib/api";
import {
  plans,
  featureFlags,
  SCALE_BILLING_START_LABEL,
  isScaleBillingLive,
  type PlanId,
} from "@/lib/launch";

function formatPrice(price: number): string {
  return price === 0 ? "Free" : `R${price.toLocaleString("en-ZA")}`;
}

const TIERS: PlanId[] = ["free", "business"];

const STARTER_CORE = ["Customers, RFQs and quotation drafts", "Air and sea shipments with public tracking", "Customer notifications", "Invoice generation", "Job profitability and reporting"];

const SCALE_CORE = ["Card and EFT payment links with direct settlement", "Automatic reconciliation and payment alerts", "Deposits, balances and transaction history", "Invite teammates and control access"];

// Short, plain-language descriptions for this page (the catalog taglines are
// longer marketing copy used elsewhere).
const PLAN_BLURB: Record<string, string> = {
  free: "Manage your freight forwarding operations from quotation to delivery.",
  business: "Automate your quotation-to-payment workflow and reduce manual administration.",
};

// One distinct icon per feature, matched by keyword so it keeps working if
// catalog wording is tweaked.
const ICON_RULES: [RegExp, LucideIcon][] = [
  [/card and eft/i, CreditCard],
  [/automatic reconciliation/i, ReceiptText],
  [/deposits, balances/i, Wallet],
  [/invite teammates/i, ShieldCheck],
  [/customer management|customer and order/i, Users],
  [/quotes? and jobs|order management/i, Package],
  [/quot/i, FileText],
  [/margin|profit|landed.?cost|costs?\b|cost eat/i, BarChart3],
  [/portal|self-service/i, Users],
  [/invoic/i, FileText],
  [/air and sea|shipment workflows/i, Ship],
  [/branded/i, Palette],
  [/tracking/i, MapPin],
  [/delivery|collection/i, Truck],
  [/sms/i, MessageCircle],
  [/email/i, Mail],
  [/dashboard|insights/i, BarChart3],
  [/orgni/i, Sparkles],
  [/follow-up/i, MessagesSquare],
  [/document/i, FileSearch],
  [/exception/i, AlertTriangle],
  [/eta|deadline/i, Clock],
  [/alert|warning/i, Bell],
  [/customs|clearance/i, ClipboardCheck],
  [/integration/i, Package],
  [/escalation/i, ArrowUpCircle],
  [/communication/i, MessageCircle],
  [/call/i, PhoneCall],
  [/priority support/i, Star],
  [/support/i, LifeBuoy],
];

function featureIcon(label: string): LucideIcon {
  for (const [re, Icon] of ICON_RULES) {
    if (re.test(label)) return Icon;
  }
  return Check;
}

const FeatureIcon = ({ label, muted }: { label: string; muted?: boolean }) => {
  const Icon = featureIcon(label);
  return (
    <span
      className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl ${
        muted ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-700"
      }`}
    >
      <Icon className="h-3.5 w-3.5" />
    </span>
  );
};

// Bold the capability name at the start of a feature line, leaving the
// explanatory tail in normal weight (e.g. **Call-centre support** for routine
// questions). Splits at the first dash/paren/colon or a connective word.
const FEATURE_BOLD_SPLIT = /\s[-–]\s|\s*\(|:\s|\sfor\s|\swith\s|\sfrom\s|\son\s|\swhen\s|\susing\s|\sincluding\s/i;
function renderFeature(text: string) {
  const idx = text.search(FEATURE_BOLD_SPLIT);
  if (idx > 0) {
    return (
      <span className="text-muted-foreground">
        <span className="font-semibold text-foreground">{text.slice(0, idx)}</span>
        {text.slice(idx)}
      </span>
    );
  }
  return <span className="font-semibold text-foreground">{text}</span>;
}

const FEATURE_GROUPS = [
  { title: "Operations", rows: [
    ["Customer management", true, true],
    ["Jobs and shipments", true, true],
    ["Air and sea freight workflows", true, true],
    ["Invoices and billing status", true, true],
    ["Delivery and collection management", true, true],
    ["Basic reporting", true, true],
  ]},
  { title: "Customer experience", rows: [
    ["Customer tracking page", true, true],
    ["Shipment status updates", true, true],
    ["Email shipment notifications", "100 / month", "Higher allowance"],
  ]},
  { title: "Cost & profit", rows: [
    ["Costs and expenses", true, true],
    ["Margin tracking", true, true],
    ["Profit per job", true, true],
    ["Landed-cost estimates", true, true],
    ["Freight-rate and quote support", true, true],
  ]},
  { title: "AI & automation", rows: [
    ["AI Assistant Agent", false, "soon"],
    ["Email integration with actions", false, "soon"],
    ["Automatic document handling", false, "soon"],
    ["Missing-document detection and follow-ups", false, "soon"],
    ["Customs and clearance workflow automation", false, "soon"],
    ["Automatic customer, supplier and agent follow-ups", false, "soon"],
    ["AI call agent", false, "soon"],
    ["Orgni Intelligence", false, "soon"],
  ]},
  { title: "Portal & channels", rows: [
    ["Customer self-service portal", false, "soon"],
    ["SMS shipment notifications", false, "soon"],
  ]},
  { title: "Integrations", rows: [
    ["Carrier integrations", false, "soon"],
    ["Customs integrations", false, "soon"],
    ["Freight-system integrations", false, "soon"],
  ]},
  { title: "Support", rows: [
    ["Standard support", true, true],
    ["Priority support", false, true],
  ]},
] as const;

function ComingSoonBadge() {
  return (
    <span className="inline-flex items-center rounded-full border border-neutral-300 bg-neutral-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-600">
      Coming soon
    </span>
  );
}

function FeatureValue({ value }: { value: boolean | string }) {
  if (value === true) return <Check className="mx-auto h-4 w-4 text-neutral-900" aria-label="Included" />;
  if (value === false) return <Minus className="mx-auto h-4 w-4 text-muted-foreground/40" aria-label="Not included" />;
  if (value === "soon") return <Clock className="mx-auto h-4 w-4 text-neutral-500" aria-label="Coming soon" />;
  return <span className="text-xs font-medium">{value}</span>;
}

export default function UpgradePage() {
  const { status, user } = useAuth();
  const isAuthed = status === "authenticated";
  const [, navigate] = useLocation();
  const { data: business } = useBusiness(user?.businessId);
  const currentPlan = business?.plan ?? "beta";
  // During beta every business is on Starter (the "free" tier) - Scale isn't
  // available to join yet. Map anything that isn't an active Scale plan to
  // Starter so it shows as the current plan.
  const currentTier: PlanId = currentPlan === "business" ? "business" : "free";
  const billingLive = featureFlags.subscriptionBilling;
  // Test control: when the billing flag is still off, the Paystack test flow can
  // still be exercised in dev, or in any environment where the server enables
  // test billing (mirror it to the client via VITE_ENABLE_TEST_BILLING=1|true).
  const envTestBilling = ["1", "true"].includes(
    String(import.meta.env.VITE_ENABLE_TEST_BILLING ?? "").toLowerCase(),
  );
  const devTestBilling = (import.meta.env.DEV || envTestBilling) && !billingLive;
  // Whether checkout is possible at all in this environment (auth-independent).
  const checkoutEnabled = billingLive || devTestBilling;
  // Scale stays behind its billing start date. The server enforces the same
  // gate on initialize/verify/webhook; this only keeps the button honest.
  const scaleBillingLive = isScaleBillingLive();
  // A plan counts as already purchased only when it is the stored plan AND the
  // subscription is active. Beta businesses display Starter as "current" but
  // have not paid for it, so they must still be able to check out.
  const hasActiveSubscription = (id: PlanId) =>
    currentPlan === id && business?.subscription_status === "active";

  const [pendingPlan, setPendingPlan] = useState<PlanId | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [yearly, setYearly] = useState(false);

  // Rollout period: joining Scale before the billing start date is a plain,
  // non-charging plan selection - no checkout, no payment.
  async function handleJoin(id: PlanId) {
    if (!isAuthed) {
      navigate("/login");
      return;
    }
    setErrorMsg(null);
    setPendingPlan(id);
    try {
      await apiFetch("/api/business/select-plan", {
        method: "POST",
        body: { plan: id },
      });
      window.location.reload();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not join the plan.");
    } finally {
      setPendingPlan(null);
    }
  }

  async function handleChoose(id: PlanId) {
    if (!isAuthed) {
      navigate("/login");
      return;
    }
    setErrorMsg(null);
    setPendingPlan(id);
    try {
      const res = await apiFetch<{ authorizationUrl: string }>(
        "/api/billing/initialize",
        { method: "POST", body: { plan: id } },
      );
      if (res.authorizationUrl) {
        window.location.href = res.authorizationUrl;
        return;
      }
      setErrorMsg("Checkout could not be started.");
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setErrorMsg(
          "Billing is not enabled yet on this server. It requires a Paystack key plus the matching billing switch (ENABLE_TEST_BILLING=1 for test keys, ENABLE_LIVE_BILLING=1 for live keys).",
        );
      } else {
        setErrorMsg(err instanceof Error ? err.message : "Checkout failed.");
      }
    } finally {
      setPendingPlan(null);
    }
  }

  return (
    <main className="min-h-screen bg-neutral-100 px-4 py-5 text-neutral-950 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-5xl space-y-8">
        <Button
          type="button"
          variant="ghost"
          className="-ml-2 w-fit text-neutral-600 hover:bg-neutral-200 hover:text-neutral-950"
          onClick={() => navigate(isAuthed ? "/dashboard" : "/")}
        >
          <ArrowLeft className="mr-2 h-4 w-4" />
          {isAuthed ? "Back to system" : "Back to home"}
        </Button>
        <header className="text-center">
        <h1 className="text-2xl font-bold tracking-tight">Choose how you run freight</h1>
      </header>

      {errorMsg && (
        <Card className="border-destructive/30 bg-destructive/5 p-4" data-testid="billing-error">
          <p className="text-sm text-destructive">{errorMsg}</p>
        </Card>
      )}

      <div role="group" aria-label="Billing period" className="mx-auto flex w-fit gap-1 rounded-xl bg-muted p-1">
        <Button size="sm" variant={yearly ? "ghost" : "outline"} aria-pressed={!yearly} onClick={() => setYearly(false)}>Monthly</Button>
        <Button size="sm" variant={yearly ? "outline" : "ghost"} aria-pressed={yearly} onClick={() => setYearly(true)}>Yearly · Save 10%</Button>
      </div>
      <div className="mx-auto grid max-w-3xl gap-5 sm:grid-cols-2">
        {TIERS.map((id) => {
          const p = plans[id];
          const isCurrent = currentTier === id;
          return (
            <Card
              key={id}
              data-testid={`plan-${id}`}
              className={`relative flex min-h-[28rem] flex-col rounded-3xl bg-card p-6 shadow-sm sm:p-8 ${id === "business" ? "ring-1 ring-border" : ""}`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xl font-bold">{p.name}</h2>
                  {id === "business" && (
                    <span className="rounded-full bg-neutral-950 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-white">Recommended</span>
                  )}
                </div>
              </div>
              <div className="mt-5 border-b border-border pb-5">
                <div className="flex items-baseline gap-1">
                  <span className="text-4xl font-bold tracking-tight">
                    {formatPrice(yearly ? Math.round(p.price * 12 * 90) / 100 : p.price)}
                  </span>
                  {p.price > 0 && (
                    <span className="text-sm text-muted-foreground">{yearly ? "/year" : "/month"}</span>
                  )}
                </div>
                {id === "business" && (
                  <p className="mt-2 text-xs font-medium text-neutral-700">Billing starts {SCALE_BILLING_START_LABEL}</p>
                )}
              </div>

              <p className="mt-5 text-sm font-semibold text-foreground">
                {id === "business" ? "Everything in Starter, plus:" : "Included"}
              </p>
              <ul className="mt-4 space-y-3">
                {(id === "business" ? SCALE_CORE : STARTER_CORE).map((feature) => (
                  <li key={feature} className="flex items-center gap-3 text-sm">
                    <FeatureIcon label={feature} muted={id === "business"} />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-5 text-xs leading-relaxed text-muted-foreground">{id === "business" ? "Payment processing fees are separate." : null}</p>

              <div className="mt-7 flex-1" />
              {yearly ? (
                <Button className="w-full rounded-xl" variant="outline" disabled>Yearly checkout unavailable</Button>
              ) : checkoutEnabled && (id === "free" || scaleBillingLive) ? (
                // Paystack checkout. handleChoose redirects to Paystack; the
                // server re-validates plan, billing date and amount.
                hasActiveSubscription(id) ? (
                  <Button className="w-full" variant="outline" disabled data-testid={`button-choose-${id}`}>
                    Current plan
                  </Button>
                ) : (
                  <Button
                    className={id === "business" ? "w-full bg-neutral-950 text-white hover:bg-neutral-800" : "w-full"}
                    variant={id === "business" ? "default" : "outline"}
                    disabled={pendingPlan !== null}
                    onClick={() => handleChoose(id)}
                    data-testid={`button-choose-${id}`}
                  >
                    {pendingPlan === id ? (
                      "Redirecting to checkout…"
                    ) : (
                      <>
                        {id === "business" ? "Choose Business" : "Choose Starter"} <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </Button>
                )
              ) : id === "free" ? (
                <Button className="w-full" variant="outline" disabled data-testid={`button-choose-${id}`}>
                  {isCurrent ? "Current plan" : "Included for every business"}
                </Button>
              ) : (
                // Scale isn't available to join yet - show a blurred "Upgrade"
                // so it reads as the next step, but clearly not active.
                <>
                  <Button className="w-full rounded-xl" variant="outline" disabled data-testid={`button-choose-${id}`}>
                    Business checkout unavailable
                  </Button>
                  <p className="mt-2 text-center text-xs text-muted-foreground">Available from {SCALE_BILLING_START_LABEL}</p>
                </>
              )}
            </Card>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 border-t border-border pt-5 text-xs text-muted-foreground">
        <span>Prices in Rand (ZAR)</span>
        <span>{plans.business.name} billing starts {SCALE_BILLING_START_LABEL}</span>
        <span>Change or cancel any time</span>
      </div>
      </div>
    </main>
  );
}

import crypto from "node:crypto";
import { getPlan, type PlanId } from "@workspace/plans";
import { logger } from "./logger";

// ─── Paystack billing client ─────────────────────────────────────────────────
// Thin wrapper over the Paystack REST API. Supports two explicitly-enabled
// modes — nothing runs on a key alone:
//   TEST: PAYSTACK_SECRET_KEY=sk_test_... AND ENABLE_TEST_BILLING=1
//   LIVE: PAYSTACK_SECRET_KEY=sk_live_... AND ENABLE_LIVE_BILLING=1
// The separate live switch is a deliberate safety catch: adding a live key by
// itself can never start moving real money without the explicit opt-in.

const PAYSTACK_BASE = "https://api.paystack.co";

export type BillingMode = "test" | "live" | "disabled";

function flagOn(name: string): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

export function billingMode(): BillingMode {
  const key = process.env.PAYSTACK_SECRET_KEY ?? "";
  if (key.startsWith("sk_live_") && flagOn("ENABLE_LIVE_BILLING")) return "live";
  if (key.startsWith("sk_test_") && flagOn("ENABLE_TEST_BILLING")) return "test";
  return "disabled";
}

export function isBillingEnabled(): boolean {
  return billingMode() !== "disabled";
}

function secretKey(): string {
  if (billingMode() === "disabled") {
    throw new Error(
      "Paystack billing is not enabled (need PAYSTACK_SECRET_KEY plus ENABLE_TEST_BILLING=1 for sk_test_ or ENABLE_LIVE_BILLING=1 for sk_live_)",
    );
  }
  return process.env.PAYSTACK_SECRET_KEY ?? "";
}

// ZAR is charged in kobo-equivalent minor units (cents). Paystack expects the
// integer minor amount.
export function planAmountMinor(planId: PlanId): number {
  return Math.round(getPlan(planId).price * 100);
}

async function paystackFetch<T>(
  path: string,
  init: RequestInit,
): Promise<T> {
  const res = await fetch(`${PAYSTACK_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const json = (await res.json()) as T & { status?: boolean; message?: string };
  if (!res.ok || json.status === false) {
    logger.warn({ path, message: json.message }, "Paystack API error");
    throw new Error(json.message ?? `Paystack request failed (${res.status})`);
  }
  return json;
}

export interface InitTransactionParams {
  email: string;
  amountMinor: number;
  reference: string;
  callbackUrl?: string;
  planCode?: string;
  metadata?: Record<string, unknown>;
}

export interface InitTransactionResult {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

export async function initializeTransaction(
  params: InitTransactionParams,
): Promise<InitTransactionResult> {
  const data = await paystackFetch<{
    data: { authorization_url: string; access_code: string; reference: string };
  }>("/transaction/initialize", {
    method: "POST",
    body: JSON.stringify({
  email: params.email,
  amount: params.amountMinor,
  currency: "ZAR",
  reference: params.reference,
  callback_url: params.callbackUrl,
  plan: params.planCode,
  metadata: params.metadata,
}),
  });
  return {
    authorizationUrl: data.data.authorization_url,
    accessCode: data.data.access_code,
    reference: data.data.reference,
  };
}

export interface VerifyTransactionResult {
  status: string;
  reference: string;
  amountMinor: number;
  currency: string | null;
  customerCode: string | null;
  metadata: Record<string, unknown> | null;
}

export async function verifyTransaction(
  reference: string,
): Promise<VerifyTransactionResult> {
  const data = await paystackFetch<{
    data: {
      status: string;
      reference: string;
      amount: number;
      currency?: string;
      customer?: { customer_code?: string };
      metadata?: Record<string, unknown>;
    };
  }>(`/transaction/verify/${encodeURIComponent(reference)}`, { method: "GET" });
  return {
    status: data.data.status,
    reference: data.data.reference,
    amountMinor: data.data.amount,
    currency: typeof data.data.currency === "string" ? data.data.currency : null,
    customerCode: data.data.customer?.customer_code ?? null,
    metadata: data.data.metadata ?? null,
  };
}

export async function fetchSubscription(
  code: string,
): Promise<{ status: string; emailToken: string | null }> {
  const res = await paystackFetch<{
    data: { status?: string; email_token?: string };
  }>(`/subscription/${encodeURIComponent(code)}`, { method: "GET" });
  return { status: res.data.status ?? "", emailToken: res.data.email_token ?? null };
}

// Stops a Paystack subscription from billing. Safe to call twice: one that has
// already ended is left alone. Needs the subscription code and its email token.
const ENDED_STATUSES = new Set(["cancelled", "completed", "non-renewing"]);

export async function disableSubscription(
  code: string,
  emailToken: string | null,
): Promise<void> {
  const current = await fetchSubscription(code);
  if (ENDED_STATUSES.has(current.status)) return;
  const token = emailToken || current.emailToken;
  if (!token) throw new Error(`No email token available to disable ${code}`);
  await paystackFetch("/subscription/disable", {
    method: "POST",
    body: JSON.stringify({ code, token }),
  });
}

// Verifies the x-paystack-signature header (HMAC-SHA512 of the raw body with
// the secret key). Requires the raw request body, not the parsed object.
function verifyLegacySignature(rawBody: Buffer | string, signature: string | undefined): boolean {
  if (!signature) return false;
  const key = process.env.PAYSTACK_SECRET_KEY ?? "";
  if (!key) return false;
  const hash = crypto.createHmac("sha512", key).update(rawBody).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(signature));
  } catch {
    return false;
  }
}

// --- Dual-header webhook verification -------------------------------------
// Legacy:  x-paystack-signature = hex HMAC-SHA512(rawBody, secret key)
// Current: Paystack-Signature   = t=<unix>,v1=<keyId>:<hex>, where hex is
//          HMAC-SHA512(`${t}.${rawBody}`, whole whsec_ signing secret).
const SIGNATURE_TOLERANCE_SECONDS = 300;

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function verifyTimestampedSignature(
  rawBody: Buffer | string,
  header: string | undefined,
  nowMs: number,
): boolean {
  const secret = process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET ?? "";
  if (!header || !secret) return false;
  let t: string | undefined;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t") t = v;
    else if (k === "v1") {
      const j = v.indexOf(":");
      sigs.push(j >= 0 ? v.slice(j + 1) : v);
    }
  }
  if (!t || !/^\d+$/.test(t) || sigs.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(t)) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const body = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  const expected = crypto
    .createHmac("sha512", secret)
    .update(`${t}.`)
    .update(body)
    .digest("hex");
  return sigs.some((s) => safeEqual(expected, s));
}

// Accepts either header. Each path needs its own secret, so accepting
// whichever one verifies does not weaken either check.
export function verifyWebhookSignature(
  rawBody: Buffer | string,
  legacySignature: string | undefined,
  timestampedSignature?: string,
  nowMs: number = Date.now(),
): boolean {
  if (timestampedSignature && verifyTimestampedSignature(rawBody, timestampedSignature, nowMs)) {
    return true;
  }
  return verifyLegacySignature(rawBody, legacySignature);
}
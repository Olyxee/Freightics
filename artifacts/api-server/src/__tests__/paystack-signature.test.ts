import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyWebhookSignature } from "../lib/paystack";

const SK = "sk_test_secret";
const WHSEC = "whsec_testsigningsecret";
const body = Buffer.from(JSON.stringify({ event: "charge.success", data: { reference: "r1" } }));
const NOW_S = 1_760_270_400;
const NOW_MS = NOW_S * 1000;

const legacy = (b: Buffer = body, key = SK) =>
  crypto.createHmac("sha512", key).update(b).digest("hex");

const stamped = (t = NOW_S, b: Buffer = body, key = WHSEC) => {
  const sig = crypto.createHmac("sha512", key).update(`${t}.`).update(b).digest("hex");
  return `t=${t},v1=whk_abc:${sig}`;
};

describe("verifyWebhookSignature", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.PAYSTACK_SECRET_KEY = SK;
    process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET = WHSEC;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it("accepts a valid legacy x-paystack-signature", () => {
    expect(verifyWebhookSignature(body, legacy(), undefined, NOW_MS)).toBe(true);
  });

  it("rejects an invalid legacy signature", () => {
    expect(verifyWebhookSignature(body, "bad", undefined, NOW_MS)).toBe(false);
  });

  it("accepts a valid Paystack-Signature", () => {
    expect(verifyWebhookSignature(body, undefined, stamped(), NOW_MS)).toBe(true);
  });

  it("accepts a rotation header where only one v1 matches", () => {
    const good = stamped().split(",v1=")[1];
    const header = `t=${NOW_S},v1=whk_old:${"0".repeat(128)},v1=${good}`;
    expect(verifyWebhookSignature(body, undefined, header, NOW_MS)).toBe(true);
  });

  it("rejects a tampered body", () => {
    const other = Buffer.from('{"event":"charge.success","data":{"reference":"r2"}}');
    expect(verifyWebhookSignature(other, undefined, stamped(), NOW_MS)).toBe(false);
  });

  it("rejects a signature made with the wrong signing secret", () => {
    expect(
      verifyWebhookSignature(body, undefined, stamped(NOW_S, body, "whsec_wrong"), NOW_MS),
    ).toBe(false);
  });

  it("rejects a timestamp older than 300 seconds", () => {
    expect(verifyWebhookSignature(body, undefined, stamped(NOW_S - 301), NOW_MS)).toBe(false);
  });

  it("rejects a Paystack-Signature when no signing secret is configured", () => {
    delete process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET;
    expect(verifyWebhookSignature(body, undefined, stamped(), NOW_MS)).toBe(false);
  });

  it("rejects a malformed Paystack-Signature", () => {
    expect(verifyWebhookSignature(body, undefined, "garbage", NOW_MS)).toBe(false);
  });

  it("rejects when both headers are missing", () => {
    expect(verifyWebhookSignature(body, undefined, undefined, NOW_MS)).toBe(false);
  });
});
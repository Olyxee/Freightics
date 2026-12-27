import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import crypto from "node:crypto";
import express from "express";
import request from "supertest";
import { DrizzleQueryError } from "drizzle-orm";

const mockDb: Record<string, any> = {
  insert: vi.fn(),
  update: vi.fn(),
};
// activatePlan runs its dedupe insert + business update in one transaction.
// These tests exercise the route logic, so the transaction just runs the
// callback against the same mocks (rollback is covered in the lifecycle tests).
// activatePlan reads the business first, to spot a subscription being replaced.
mockDb.query = { businessesTable: { findFirst: vi.fn(async () => undefined) } };
mockDb.transaction = vi.fn(async (fn: (tx: typeof mockDb) => Promise<unknown>) =>
  fn(mockDb),
);

vi.mock("@workspace/db", () => ({
  db: mockDb,
  businessesTable: {},
  billingEventsTable: {},
}));

const mockIsScaleBillingLive = vi.fn();

vi.mock("@workspace/plans", () => ({
  isValidPlanId: (id: string) =>
    ["beta", "free", "pro", "business"].includes(id),
  isScaleBillingLive: (...args: unknown[]) => mockIsScaleBillingLive(...args),
  getPlan: (id: string) =>
    ({
      beta: { price: 0, active: true },
      free: { price: 89, active: true },
      pro: { price: 89, active: false },
      business: { price: 999, active: true },
    })[id as "beta" | "free" | "pro" | "business"],
  SCALE_BILLING_START_LABEL: "30 September 2026",
}));

vi.mock("../lib/auth", () => ({
  requireAuth: (
    req: express.Request,
    _res: express.Response,
    next: express.NextFunction,
  ) => {
    (req as any).businessId = "biz_test";
    (req as any).userId = "user_test";
    next();
  },
  requireMinimumRole: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

vi.mock("../lib/id", () => ({
  generateId: () => "test-event-id",
}));

vi.mock("../lib/env", () => ({
  getAllowedOrigins: () => true,
}));

vi.mock("../lib/paystack", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/paystack")>();
  return {
    ...actual,
    initializeTransaction: vi.fn(),
    verifyTransaction: vi.fn(),
  };
});

const TEST_SECRET_KEY = "sk_test_test_secret_key";

// What drizzle-orm (node-postgres) actually throws on a unique violation: a
// DrizzleQueryError with no `code` of its own, wrapping the pg error as `cause`.
function wrappedUniqueViolation() {
  const pgError = Object.assign(
    new Error(
      'duplicate key value violates unique constraint "billing_events_dedupe_key_key"',
    ),
    { code: "23505", constraint: "billing_events_dedupe_key_key" },
  );
  return new DrizzleQueryError(
    'insert into "billing_events" ("id", "dedupe_key", "event_type", "reference", "business_id") values ($1, $2, $3, $4, $5)',
    [],
    pgError,
  );
}

function makeInsertChain() {
  return { values: vi.fn(() => Promise.resolve()) };
}

function makeUpdateChain() {
  return { set: vi.fn(() => ({ where: vi.fn(() => Promise.resolve()) })) };
}

async function buildApp() {
  const app = express();

  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as any).rawBody = buf;
      },
    }),
  );

  const { default: billingRouter } = await import("../routes/billing");
  app.use(billingRouter);

  return app;
}

function signPayload(payload: string) {
  return crypto
    .createHmac("sha512", TEST_SECRET_KEY)
    .update(payload)
    .digest("hex");
}

function validChargeSuccessPayload(overrides: Record<string, unknown> = {}) {
  return {
    event: "charge.success",
    data: {
      reference: "olyxee_biz_test_123",
      amount: 8900,
      currency: "ZAR",
      status: "success",
      customer: { customer_code: "CUS_test" },
      metadata: {
        businessId: "biz_test",
        plan: "free",
      },
      ...overrides,
    },
  };
}

describe("POST /api/billing/webhook", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PAYSTACK_SECRET_KEY = TEST_SECRET_KEY;
    process.env.ENABLE_TEST_BILLING = "1";
    delete process.env.ENABLE_LIVE_BILLING;

    mockIsScaleBillingLive.mockReturnValue(true);
    mockDb.insert.mockReturnValue(makeInsertChain());
    mockDb.update.mockReturnValue(makeUpdateChain());
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("stores the Paystack subscription code from a subscription charge event", async () => {
    const app = await buildApp();
    const payload = JSON.stringify(
      validChargeSuccessPayload({
        subscription: {
          subscription_code: "SUB_test_123",
        },
      }),
    );
    const signature = signPayload(payload);
    const updateSet = vi.fn(() => ({
      where: vi.fn(() => Promise.resolve()),
    }));

    mockDb.update.mockReturnValue({ set: updateSet });
    const insertValues = vi.fn(() => Promise.resolve());
    mockDb.insert.mockReturnValue({ values: insertValues });

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(200);
    expect(res.body.activated).toBe(true);

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        billingSubscriptionCode: "SUB_test_123",
        currentPeriodStart: expect.any(Date),
        currentPeriodEnd: expect.any(Date),
      }),
    );
  });

  it("activates a subscription for a valid signed charge.success event", async () => {
    const app = await buildApp();
    const payload = JSON.stringify(validChargeSuccessPayload());
    const signature = signPayload(payload);
    const updateSet = vi.fn(() => ({
      where: vi.fn(() => Promise.resolve()),
    }));

    mockDb.update.mockReturnValue({ set: updateSet });

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      received: true,
      processed: true,
      activated: true,
    });

    const insertValues = mockDb.insert.mock.results[0]?.value?.values;

    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "paystack:charge.success:olyxee_biz_test_123",
        eventType: "charge.success",
        reference: "olyxee_biz_test_123",
        businessId: "biz_test",
      }),
    );

    expect(mockDb.update).toHaveBeenCalledTimes(1);
    expect(updateSet).toHaveBeenCalledTimes(1);

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: "free",
        subscriptionStatus: "active",
        billingCustomerCode: "CUS_test",
        cancelAtPeriodEnd: false,
        subscriptionCancelledAt: null,
        currentPeriodStart: expect.any(Date),
        currentPeriodEnd: expect.any(Date),
      }),
    );

    // No subscription code on the initial charge: the stored code (linked by
    // subscription.create) must not be overwritten with null.
    expect(
      (updateSet.mock.calls[0] as unknown[])[0] as Record<string, unknown>,
    ).not.toHaveProperty("billingSubscriptionCode");

    const savedValues = (updateSet.mock.calls[0] as unknown[])[0] as {
      currentPeriodStart: Date;
      currentPeriodEnd: Date;
    };

    expect((savedValues.currentPeriodEnd as Date).getTime()).toBeGreaterThan(
      (savedValues.currentPeriodStart as Date).getTime(),
    );
  });

  it("returns 200 without duplicate activation for a repeated event", async () => {
    const app = await buildApp();
    const payload = JSON.stringify(validChargeSuccessPayload());
    const signature = signPayload(payload);

    mockDb.insert.mockReturnValue({
      values: vi.fn(() => Promise.reject(wrappedUniqueViolation())),
    });

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      received: true,
      processed: true,
      activated: false,
    });

    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("returns 500 for a transient activation failure so Paystack can retry", async () => {
    const app = await buildApp();
    const payload = JSON.stringify(validChargeSuccessPayload());
    const signature = signPayload(payload);

    mockDb.insert.mockReturnValue({
      values: vi.fn(() => Promise.reject(new Error("database unavailable"))),
    });

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Webhook processing failed" });
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("rejects an invalid webhook signature", async () => {
    const app = await buildApp();
    const payload = JSON.stringify(validChargeSuccessPayload());

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", "invalid-signature")
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "Invalid signature" });
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON", async () => {
    const app = await buildApp();
    const payload = "{invalid-json";
    const signature = signPayload(payload);

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(400);
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("rejects charge.success without a transaction reference", async () => {
    const app = await buildApp();
    const payload = JSON.stringify(
      validChargeSuccessPayload({ reference: undefined }),
    );
    const signature = signPayload(payload);

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Missing transaction reference" });
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("rejects charge.success without required billing metadata", async () => {
    const app = await buildApp();
    const payload = JSON.stringify(
      validChargeSuccessPayload({
        metadata: {},
      }),
    );
    const signature = signPayload(payload);

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Missing billing metadata" });
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("rejects a payment amount that does not match the selected plan", async () => {
    const app = await buildApp();
    const payload = JSON.stringify(
      validChargeSuccessPayload({
        amount: 100,
      }),
    );
    const signature = signPayload(payload);

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Payment does not match an activatable plan",
    });
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it.each([
    ["a non-ZAR currency", { currency: "USD" }],
    ["a missing currency", { currency: undefined }],
    ["a missing amount", { amount: undefined }],
  ])("rejects charge.success with %s", async (_label, overrides) => {
    const app = await buildApp();
    const payload = JSON.stringify(validChargeSuccessPayload(overrides));
    const signature = signPayload(payload);

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Payment does not match an activatable plan" });
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("acknowledges non-charge.success events without processing them", async () => {
    const app = await buildApp();
    const payload = JSON.stringify({
      event: "invoice.update",
      data: {},
    });
    const signature = signPayload(payload);

    const res = await request(app)
      .post("/billing/webhook")
      .set("x-paystack-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      received: true,
      processed: false,
    });
    expect(mockDb.insert).not.toHaveBeenCalled();
  });
});
describe("GET /api/billing/verify/:reference", () => {
  const originalEnv = { ...process.env };
  const reference = "olyxee_biz_test_123";

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.PAYSTACK_SECRET_KEY = TEST_SECRET_KEY;
    process.env.ENABLE_TEST_BILLING = "1";
    delete process.env.ENABLE_LIVE_BILLING;

    mockIsScaleBillingLive.mockReturnValue(true);
    mockDb.insert.mockReturnValue(makeInsertChain());
    mockDb.update.mockReturnValue(makeUpdateChain());

    const { verifyTransaction } = await import("../lib/paystack");
    vi.mocked(verifyTransaction).mockResolvedValue({
      status: "success",
      reference,
      amountMinor: 8900,
      currency: "ZAR",
      customerCode: "CUS_test",
      metadata: { businessId: "biz_test", plan: "free" },
    });
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("activates the plan on first verification", async () => {
    const app = await buildApp();

    const res = await request(app).get(`/billing/verify/${reference}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "success", activated: true });
    expect(mockDb.insert.mock.results[0]?.value?.values).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: `paystack:charge.success:${reference}`,
        eventType: "transaction.verify",
      }),
    );
    expect(mockDb.update).toHaveBeenCalledTimes(1);
  });

  it("returns success without re-activating when the webhook already processed the payment", async () => {
    const app = await buildApp();
    mockDb.insert.mockReturnValue({
      values: vi.fn(() => Promise.reject(wrappedUniqueViolation())),
    });

    const res = await request(app).get(`/billing/verify/${reference}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "success", activated: false });
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("still returns 502 for a wrapped database error that is not a duplicate", async () => {
    const app = await buildApp();
    mockDb.insert.mockReturnValue({
      values: vi.fn(() =>
        Promise.reject(
          new DrizzleQueryError(
            "insert into billing_events",
            [],
            Object.assign(new Error('relation "billing_events" does not exist'), {
              code: "42P01",
            }),
          ),
        ),
      ),
    });

    const res = await request(app).get(`/billing/verify/${reference}`);

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: "Could not verify transaction" });
    expect(mockDb.update).not.toHaveBeenCalled();
  });
  it.each([
    ["a non-ZAR currency", { currency: "USD" }],
    ["a missing currency", { currency: null }],
    ["a mismatched amount", { amountMinor: 100 }],
  ])("rejects verification with %s and activates nothing", async (_label, overrides) => {
    const app = await buildApp();
    const { verifyTransaction } = await import("../lib/paystack");
    vi.mocked(verifyTransaction).mockResolvedValue({
      status: "success",
      reference,
      amountMinor: 8900,
      currency: "ZAR",
      customerCode: "CUS_test",
      metadata: { businessId: "biz_test", plan: "free" },
      ...overrides,
    });

    const res = await request(app).get(`/billing/verify/${reference}`);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Transaction amount or currency does not match plan" });
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
  });
});

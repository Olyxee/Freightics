import { describe, it, expect, vi, beforeEach, afterAll, afterEach } from "vitest";
import crypto from "node:crypto";
import express from "express";
import request from "supertest";
import { DrizzleQueryError } from "drizzle-orm";

// ─── In-memory fake of the parts of drizzle the billing code uses ────────────
// Rows are plain objects; `eq(col, val)` is mocked to a {col, val} predicate so
// queries can be evaluated against the fake tables. Transactions snapshot and
// roll back on error, like Postgres.

type Row = Record<string, any>;
const state: {
  businesses: Row[];
  events: Row[];
  failNextBusinessUpdate: boolean;
  // Runs just before the next business UPDATE executes: simulates a write by
  // another request landing between our read and our write.
  beforeNextBusinessUpdate: (() => void) | null;
} = {
  businesses: [],
  events: [],
  failNextBusinessUpdate: false,
  beforeNextBusinessUpdate: null,
};

const businessesTable = {
  __name: "businesses",
  id: "id",
  plan: "plan",
  billingSubscriptionCode: "billingSubscriptionCode",
  billingCustomerCode: "billingCustomerCode",
  subscriptionStatus: "subscriptionStatus",
  cancelAtPeriodEnd: "cancelAtPeriodEnd",
  currentPeriodEnd: "currentPeriodEnd",
};
const billingEventsTable = { __name: "billing_events", dedupeKey: "dedupeKey" };

type Where =
  | { col: string; val: unknown }
  | { and: Where[] }
  | { or: Where[] }
  | { isNull: string }
  | { lte: [string, Date] }
  | undefined;
function matches(row: Row, where: Where): boolean {
  if (!where) return true;
  if ("and" in where) return where.and.every((w) => matches(row, w));
  if ("or" in where) return where.or.some((w) => matches(row, w));
  if ("isNull" in where) return row[where.isNull] == null;
  if ("lte" in where) {
    const v = row[where.lte[0]];
    return v instanceof Date && v.getTime() <= where.lte[1].getTime();
  }
  return row[where.col] === where.val;
}

function wrappedUniqueViolation() {
  return new DrizzleQueryError(
    'insert into "billing_events"',
    [],
    Object.assign(new Error("duplicate key value violates unique constraint"), {
      code: "23505",
    }),
  );
}

function makeExecutor() {
  return {
    insert(table: { __name: string }) {
      return {
        values(v: Row) {
          const run = (ignoreConflict: boolean) => {
            if (table.__name !== "billing_events") return;
            if (state.events.some((e) => e.dedupeKey === v.dedupeKey)) {
              if (ignoreConflict) return;
              throw wrappedUniqueViolation();
            }
            state.events.push({ ...v });
          };
          return {
            onConflictDoNothing: async () => run(true),
            then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
              return Promise.resolve()
                .then(() => run(false))
                .then(res, rej);
            },
          };
        },
      };
    },
    update(table: { __name: string }) {
      return {
        set(changes: Row) {
          return {
            where(where: Where) {
              const run = (): Row[] => {
                if (table.__name !== "businesses") return [];
                if (state.beforeNextBusinessUpdate) {
                  const hook = state.beforeNextBusinessUpdate;
                  state.beforeNextBusinessUpdate = null;
                  hook();
                  // Committed by another transaction: survives our rollback.
                  externalWrites.push(hook);
                }
                if (state.failNextBusinessUpdate) {
                  state.failNextBusinessUpdate = false;
                  throw new Error("database unavailable");
                }
                const hit = state.businesses.filter((b) => matches(b, where));
                for (const b of hit) Object.assign(b, changes);
                return hit.map((b) => ({ id: b.id }));
              };
              return {
                returning: async () => run(),
                then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
                  return Promise.resolve().then(run).then(res, rej);
                },
              };
            },
          };
        },
      };
    },
  };
}

// Writes made by "other requests" (see beforeNextBusinessUpdate). They are
// separate transactions, so a rollback of ours must not undo them.
const externalWrites: Array<() => void> = [];

const mockDb = {
  query: {
    businessesTable: {
      findFirst: async ({ where }: { where: Where }) =>
        state.businesses.find((b) => matches(b, where)),
      findMany: async ({ where }: { where: Where }) =>
        state.businesses.filter((b) => matches(b, where)),
    },
    billingEventsTable: {
      findFirst: async ({ where }: { where: Where }) =>
        state.events.find((e) => matches(e, where)),
    },
  },
  ...makeExecutor(),
  async transaction(fn: (tx: ReturnType<typeof makeExecutor>) => Promise<unknown>) {
    const snapshot = {
      businesses: structuredClone(state.businesses),
      events: structuredClone(state.events),
    };
    try {
      return await fn(makeExecutor());
    } catch (err) {
      state.businesses = snapshot.businesses;
      state.events = snapshot.events;
      for (const write of externalWrites.splice(0)) write();
      throw err;
    }
  },
};

vi.mock("@workspace/db", () => ({ db: mockDb, businessesTable, billingEventsTable }));

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    eq: (col: string, val: unknown) => ({ col, val }),
    and: (...conds: Where[]) => ({ and: conds }),
    or: (...conds: Where[]) => ({ or: conds }),
    isNull: (col: string) => ({ isNull: col }),
    lte: (col: string, val: Date) => ({ lte: [col, val] }),
  };
});

vi.mock("@workspace/plans", () => ({
  isValidPlanId: (id: string) => ["beta", "free", "pro", "business"].includes(id),
  isScaleBillingLive: () => true,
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
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as any).businessId = "biz_1";
    next();
  },
  requireMinimumRole: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

let idCounter = 0;
vi.mock("../lib/id", () => ({ generateId: () => `evt_${++idCounter}` }));
vi.mock("../lib/env", () => ({ getAllowedOrigins: () => true }));
vi.mock("../lib/paystack", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/paystack")>();
  return { ...actual, verifyTransaction: vi.fn(), disableSubscription: vi.fn() };
});

const SECRET = "sk_test_lifecycle_secret";
const SCALE_CODE = "PLN_scale_test";
const STARTER_CODE = "PLN_starter_test";
const DAY = 24 * 60 * 60 * 1000;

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

function send(app: express.Express, body: unknown) {
  const payload = JSON.stringify(body);
  const signature = crypto.createHmac("sha512", SECRET).update(payload).digest("hex");
  return request(app)
    .post("/billing/webhook")
    .set("x-paystack-signature", signature)
    .set("Content-Type", "application/json")
    .send(payload);
}

function scaleBusiness(overrides: Row = {}): Row {
  return {
    id: "biz_1",
    plan: "business",
    subscriptionStatus: "active",
    billingCustomerCode: "CUS_1",
    billingSubscriptionCode: null,
    billingEmailToken: null,
    cancelAtPeriodEnd: false,
    subscriptionCancelledAt: null,
    currentPeriodStart: new Date(Date.now() - 10 * DAY),
    currentPeriodEnd: new Date(Date.now() + 20 * DAY),
    ...overrides,
  };
}

function subEvent(event: string, data: Row = {}) {
  return {
    event,
    data: {
      subscription_code: "SUB_1",
      status: event === "subscription.disable" ? "cancelled" : "non-renewing",
      customer: { customer_code: "CUS_1" },
      plan: { plan_code: SCALE_CODE },
      ...data,
    },
  };
}

const biz = () => state.businesses[0]!;

describe("Paystack subscription lifecycle webhooks", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.PAYSTACK_SECRET_KEY = SECRET;
    process.env.ENABLE_TEST_BILLING = "1";
    delete process.env.ENABLE_LIVE_BILLING;
    process.env.PAYSTACK_SCALE_PLAN_CODE = SCALE_CODE;
    process.env.PAYSTACK_STARTER_PLAN_CODE = STARTER_CODE;
    state.businesses = [];
    state.events = [];
    state.failNextBusinessUpdate = false;
    state.beforeNextBusinessUpdate = null;
    externalWrites.length = 0;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe("subscription.not_renew", () => {
    it("marks the subscription non-renewing but keeps Scale until the paid period ends", async () => {
      state.businesses = [scaleBusiness()];
      const periodEnd = biz().currentPeriodEnd;

      const res = await send(await buildApp(), subEvent("subscription.not_renew"));

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ received: true, processed: true, changed: true });
      expect(biz()).toMatchObject({
        plan: "business",
        subscriptionStatus: "active",
        cancelAtPeriodEnd: true,
        billingSubscriptionCode: "SUB_1",
        currentPeriodEnd: periodEnd,
      });
      expect(biz().subscriptionCancelledAt).toBeInstanceOf(Date);
      expect(state.events.map((e) => e.dedupeKey)).toEqual([
        "paystack:subscription.not_renew:SUB_1",
      ]);
    });

    it("ignores a duplicate delivery without changing the recorded cancellation", async () => {
      state.businesses = [scaleBusiness()];
      const app = await buildApp();

      await send(app, subEvent("subscription.not_renew"));
      const cancelledAt = biz().subscriptionCancelledAt;
      const res = await send(app, subEvent("subscription.not_renew"));

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ received: true, processed: true, changed: false, duplicate: true });
      expect(biz().subscriptionCancelledAt).toEqual(cancelledAt);
      expect(biz().plan).toBe("business");
      expect(state.events).toHaveLength(1);
    });

    it("downgrades to Starter at once if the paid period has already ended", async () => {
      state.businesses = [scaleBusiness({ currentPeriodEnd: new Date(Date.now() - DAY) })];

      await send(await buildApp(), subEvent("subscription.not_renew"));

      expect(biz()).toMatchObject({
        plan: "free",
        subscriptionStatus: "cancelled",
        cancelAtPeriodEnd: false,
      });
    });

    it("does not reopen a subscription that was already disabled (out-of-order delivery)", async () => {
      state.businesses = [scaleBusiness()];
      const app = await buildApp();

      await send(app, subEvent("subscription.disable"));
      await send(app, subEvent("subscription.not_renew"));

      expect(biz().subscriptionStatus).toBe("cancelled");
      expect(biz().plan).toBe("business"); // paid period still running
    });
  });

  describe("subscription.disable", () => {
    it("cancels but keeps Scale access while paid time remains", async () => {
      state.businesses = [scaleBusiness()];

      const res = await send(await buildApp(), subEvent("subscription.disable"));

      expect(res.status).toBe(200);
      expect(biz()).toMatchObject({
        plan: "business",
        subscriptionStatus: "cancelled",
        cancelAtPeriodEnd: true,
      });
      expect(biz().subscriptionCancelledAt).toBeInstanceOf(Date);
    });

    it("downgrades to Starter when the paid entitlement has expired", async () => {
      state.businesses = [
        scaleBusiness({
          cancelAtPeriodEnd: true,
          subscriptionCancelledAt: new Date(Date.now() - 30 * DAY),
          currentPeriodEnd: new Date(Date.now() - 60_000),
        }),
      ];

      await send(await buildApp(), subEvent("subscription.disable"));

      expect(biz()).toMatchObject({
        plan: "free",
        subscriptionStatus: "cancelled",
        cancelAtPeriodEnd: false,
      });
    });

    it("ignores a duplicate disable delivery", async () => {
      state.businesses = [scaleBusiness({ currentPeriodEnd: new Date(Date.now() - DAY) })];
      const app = await buildApp();

      await send(app, subEvent("subscription.disable"));
      const res = await send(app, subEvent("subscription.disable"));

      expect(res.body).toMatchObject({ processed: true, duplicate: true, changed: false });
      expect(biz().plan).toBe("free");
      expect(state.events).toHaveLength(1);
    });

    it("rolls back and returns 500 on a failed update so Paystack's retry is processed", async () => {
      state.businesses = [scaleBusiness({ currentPeriodEnd: new Date(Date.now() - DAY) })];
      const app = await buildApp();
      state.failNextBusinessUpdate = true;

      const first = await send(app, subEvent("subscription.disable"));
      expect(first.status).toBe(500);
      expect(state.events).toHaveLength(0); // dedupe row rolled back
      expect(biz().plan).toBe("business");

      const retry = await send(app, subEvent("subscription.disable"));
      expect(retry.status).toBe(200);
      expect(retry.body).toMatchObject({ processed: true, changed: true });
      expect(biz().plan).toBe("free");
    });
  });

  describe("matching safety", () => {
    it("does not touch a business linked to a different live subscription", async () => {
      state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_NEW" })];

      const res = await send(await buildApp(), subEvent("subscription.disable", { subscription_code: "SUB_OLD" }));

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ processed: false });
      expect(biz().subscriptionStatus).toBe("active");
      expect(state.events).toHaveLength(0);
    });

    it("does not cancel Scale on a customer-code match when the plan code is for Starter", async () => {
      state.businesses = [scaleBusiness()];

      const res = await send(
        await buildApp(),
        subEvent("subscription.disable", { plan: { plan_code: STARTER_CODE } }),
      );

      expect(res.body).toMatchObject({ processed: false });
      expect(biz().subscriptionStatus).toBe("active");
    });

    it.each(["subscription.not_renew", "subscription.disable"])(
      "does not apply %s matched only by customer code without a plan code",
      async (event) => {
        state.businesses = [scaleBusiness()]; // no stored subscription code

        const res = await send(await buildApp(), subEvent(event, { plan: undefined }));

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          processed: false,
          reason: "no plan code to confirm the customer match",
        });
        expect(biz()).toMatchObject({ subscriptionStatus: "active", cancelAtPeriodEnd: false });
        expect(state.events).toHaveLength(0);
      },
    );

    it("applies a cancellation without a plan code when the subscription code matches exactly", async () => {
      state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_1" })];

      const res = await send(await buildApp(), subEvent("subscription.disable", { plan: undefined }));

      expect(res.body).toMatchObject({ processed: true, changed: true });
      expect(biz().subscriptionStatus).toBe("cancelled");
    });

    it("accepts the subscription code nested under data.subscription", async () => {
      state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_1" })];

      const res = await send(await buildApp(), {
        event: "subscription.not_renew",
        data: { subscription: { subscription_code: "SUB_1" } },
      });

      expect(res.body).toMatchObject({ processed: true, changed: true });
      expect(biz().cancelAtPeriodEnd).toBe(true);
    });
  });

  describe("subscription.create", () => {
    it("links the subscription code and adopts Paystack's next payment date", async () => {
      state.businesses = [scaleBusiness()];
      const next = new Date(Date.now() + 30 * DAY).toISOString();

      await send(
        await buildApp(),
        subEvent("subscription.create", { email_token: "tok_1", next_payment_date: next }),
      );

      expect(biz()).toMatchObject({
        billingSubscriptionCode: "SUB_1",
        billingEmailToken: "tok_1",
        currentPeriodEnd: new Date(next),
      });
    });

    it("replaces an ended subscription's code after a re-subscription", async () => {
      state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_OLD" })];
      state.events = [{ dedupeKey: "paystack:subscription.disable:SUB_OLD" }];

      await send(await buildApp(), subEvent("subscription.create", { subscription_code: "SUB_NEW" }));

      expect(biz().billingSubscriptionCode).toBe("SUB_NEW");
    });
  });

  describe("invoice.payment_failed", () => {
    it("marks a due subscription past_due without removing the plan", async () => {
      state.businesses = [
        scaleBusiness({ billingSubscriptionCode: "SUB_1", currentPeriodEnd: new Date(Date.now() - 60_000) }),
      ];

      const res = await send(await buildApp(), {
        event: "invoice.payment_failed",
        data: { invoice_code: "INV_1", subscription: { subscription_code: "SUB_1" } },
      });

      expect(res.body).toMatchObject({ processed: true, changed: true });
      expect(biz()).toMatchObject({ plan: "business", subscriptionStatus: "past_due" });
    });

    it("does not change state for a failure while the paid period is still far from ending", async () => {
      state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_1" })];

      await send(await buildApp(), {
        event: "invoice.payment_failed",
        data: { invoice_code: "INV_1", subscription: { subscription_code: "SUB_1" } },
      });

      expect(biz().subscriptionStatus).toBe("active");
    });
  });

  describe("invoice.payment_failed dedupe", () => {
    it("does not treat another business's failure as a duplicate when invoice_code is absent", async () => {
      const due = new Date(Date.now() - 60_000);
      state.businesses = [
        scaleBusiness({ id: "biz_1", billingSubscriptionCode: "SUB_1", currentPeriodEnd: due }),
        scaleBusiness({
          id: "biz_2",
          billingCustomerCode: "CUS_2",
          billingSubscriptionCode: "SUB_2",
          currentPeriodEnd: due,
        }),
      ];
      const app = await buildApp();

      // Neither event has invoice_code or created_at: the fallback parts are
      // identical apart from the subscription, and must not collide.
      await send(app, { event: "invoice.payment_failed", data: { subscription: { subscription_code: "SUB_1" } } });
      await send(app, { event: "invoice.payment_failed", data: { subscription: { subscription_code: "SUB_2" } } });

      expect(state.businesses.map((b) => b.subscriptionStatus)).toEqual(["past_due", "past_due"]);
      expect(state.events.map((e) => e.dedupeKey)).toEqual([
        "paystack:invoice.payment_failed:biz_1:SUB_1:na",
        "paystack:invoice.payment_failed:biz_2:SUB_2:na",
      ]);
    });
  });

  describe("concurrent changes", () => {
    it("rolls back a cancellation if the business changed after it was read, then applies it on retry", async () => {
      state.businesses = [scaleBusiness({ currentPeriodEnd: new Date(Date.now() - DAY) })];
      const app = await buildApp();
      // Another request changes the business between our read and our write.
      state.beforeNextBusinessUpdate = () => {
        biz().subscriptionStatus = "past_due";
      };

      const first = await send(app, subEvent("subscription.disable"));
      expect(first.status).toBe(500);
      expect(state.events).toHaveLength(0); // dedupe row rolled back
      expect(biz()).toMatchObject({ plan: "business", subscriptionStatus: "past_due" });

      // Paystack's retry re-evaluates against the current state.
      const retry = await send(app, subEvent("subscription.disable"));
      expect(retry.status).toBe(200);
      expect(biz()).toMatchObject({ plan: "free", subscriptionStatus: "cancelled" });
    });
  });

  describe("activation transaction", () => {
    const charge = () => ({
      event: "charge.success",
      data: {
        reference: "olyxee_biz_1_1",
        amount: 99900,
        currency: "ZAR",
        customer: { customer_code: "CUS_1" },
        metadata: { businessId: "biz_1", plan: "business" },
      },
    });

    it("rolls back the dedupe row when the business update fails, so the webhook retry activates", async () => {
      state.businesses = [
        scaleBusiness({ plan: "beta", subscriptionStatus: "beta", currentPeriodEnd: null }),
      ];
      const app = await buildApp();
      state.failNextBusinessUpdate = true;

      const first = await send(app, charge());
      expect(first.status).toBe(500);
      expect(state.events).toHaveLength(0);
      expect(biz().plan).toBe("beta");

      const retry = await send(app, charge());
      expect(retry.status).toBe(200);
      expect(retry.body).toMatchObject({ processed: true, activated: true });
      expect(biz()).toMatchObject({ plan: "business", subscriptionStatus: "active" });
      expect(state.events.map((e) => e.dedupeKey)).toEqual([
        "paystack:charge.success:olyxee_biz_1_1",
      ]);
    });

    it("rolls back on a failed update during browser verification, so the next verify activates", async () => {
      state.businesses = [
        scaleBusiness({ plan: "beta", subscriptionStatus: "beta", currentPeriodEnd: null }),
      ];
      const { verifyTransaction } = await import("../lib/paystack");
      vi.mocked(verifyTransaction).mockResolvedValue({
        status: "success",
        reference: "olyxee_biz_1_2",
        amountMinor: 99900,
        currency: "ZAR",
        customerCode: "CUS_1",
        metadata: { businessId: "biz_1", plan: "business" },
      });
      const app = await buildApp();
      state.failNextBusinessUpdate = true;

      const first = await request(app).get("/billing/verify/olyxee_biz_1_2");
      expect(first.status).toBe(502);
      expect(state.events).toHaveLength(0);
      expect(biz().plan).toBe("beta");

      const second = await request(app).get("/billing/verify/olyxee_biz_1_2");
      expect(second.status).toBe(200);
      expect(second.body).toEqual({ status: "success", activated: true });
      expect(biz()).toMatchObject({ plan: "business", subscriptionStatus: "active" });
    });

    it("treats a second activation of the same payment as a duplicate after a successful one", async () => {
      state.businesses = [
        scaleBusiness({ plan: "beta", subscriptionStatus: "beta", currentPeriodEnd: null }),
      ];
      const app = await buildApp();

      await send(app, charge());
      const again = await send(app, charge());

      expect(again.body).toMatchObject({ processed: true, activated: false });
      expect(state.events).toHaveLength(1);
    });
  });

  describe("invoice.update", () => {
    const paidInvoice = (overrides: Row = {}) => ({
      event: "invoice.update",
      data: {
        invoice_code: "INV_2",
        status: "success",
        paid: true,
        amount: 99900,
        currency: "ZAR",
        subscription: {
          subscription_code: "SUB_1",
          next_payment_date: new Date(Date.now() + 30 * DAY).toISOString(),
        },
        ...overrides,
      },
    });

    it("restores a past_due subscription and extends the paid period on a paid renewal", async () => {
      state.businesses = [
        scaleBusiness({
          billingSubscriptionCode: "SUB_1",
          subscriptionStatus: "past_due",
          currentPeriodEnd: new Date(Date.now() - DAY),
        }),
      ];
      const invoice = paidInvoice();

      await send(await buildApp(), invoice);

      expect(biz()).toMatchObject({
        plan: "business",
        subscriptionStatus: "active",
        currentPeriodEnd: new Date(invoice.data.subscription.next_payment_date),
      });
    });

    it("does not extend access when the amount does not match the plan", async () => {
      state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_1", subscriptionStatus: "past_due" })];

      await send(await buildApp(), paidInvoice({ amount: 100 }));

      expect(biz().subscriptionStatus).toBe("past_due");
    });

    it.each([
      ["a missing amount", { amount: undefined }],
      ["a missing currency", { currency: undefined }],
      ["a non-ZAR currency", { currency: "USD" }],
    ])("does not extend access for an invoice with %s", async (_label, overrides) => {
      const periodEnd = new Date(Date.now() - DAY);
      state.businesses = [
        scaleBusiness({
          billingSubscriptionCode: "SUB_1",
          subscriptionStatus: "past_due",
          currentPeriodEnd: periodEnd,
        }),
      ];

      await send(await buildApp(), paidInvoice(overrides));

      expect(biz().subscriptionStatus).toBe("past_due");
      expect(biz().currentPeriodEnd).toEqual(periodEnd);
    });

    it("accepts the currency from data.transaction when not at the top level", async () => {
      state.businesses = [
        scaleBusiness({ billingSubscriptionCode: "SUB_1", subscriptionStatus: "past_due" }),
      ];

      await send(
        await buildApp(),
        paidInvoice({ currency: undefined, transaction: { reference: "r", currency: "ZAR" } }),
      );

      expect(biz().subscriptionStatus).toBe("active");
    });

    it("does not re-grant access to a cancelled subscription", async () => {
      state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_1", subscriptionStatus: "cancelled" })];

      await send(await buildApp(), paidInvoice());

      expect(biz().subscriptionStatus).toBe("cancelled");
    });
  });

  it("acknowledges a recurring charge.success that has no checkout metadata", async () => {
    state.businesses = [scaleBusiness()];

    const res = await send(await buildApp(), {
      event: "charge.success",
      data: { reference: "recurring_ref", amount: 99900, plan: { plan_code: SCALE_CODE } },
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, processed: false });
    expect(state.events).toHaveLength(0);
  });
});

describe("subscription expiry", () => {
  beforeEach(() => {
    state.businesses = [];
    state.events = [];
  });

  it("decides expiry only once the paid period has ended", async () => {
    const { lapsedEntitlementChanges } = await import("../lib/subscription-lifecycle");
    const now = new Date();
    const future = new Date(now.getTime() + DAY);
    const past = new Date(now.getTime() - DAY);
    const base = { plan: "business", subscriptionStatus: "active", cancelAtPeriodEnd: false };

    expect(lapsedEntitlementChanges({ ...base, currentPeriodEnd: past }, now)).toBeNull();
    expect(
      lapsedEntitlementChanges({ ...base, cancelAtPeriodEnd: true, currentPeriodEnd: future }, now),
    ).toBeNull();
    expect(
      lapsedEntitlementChanges({ ...base, cancelAtPeriodEnd: true, currentPeriodEnd: past }, now),
    ).toEqual({ plan: "free", subscriptionStatus: "cancelled", cancelAtPeriodEnd: false });
    expect(
      lapsedEntitlementChanges({ ...base, subscriptionStatus: "cancelled", currentPeriodEnd: null }, now),
    ).toEqual({ plan: "free", subscriptionStatus: "cancelled", cancelAtPeriodEnd: false });
    expect(
      lapsedEntitlementChanges(
        { plan: "beta", subscriptionStatus: "beta", cancelAtPeriodEnd: false, currentPeriodEnd: null },
        now,
      ),
    ).toBeNull();
  });

  it("downgrades a lapsed non-renewing Scale business on read, once", async () => {
    const { expireLapsedSubscription } = await import("../lib/subscription-lifecycle");
    state.businesses = [
      scaleBusiness({ cancelAtPeriodEnd: true, currentPeriodEnd: new Date(Date.now() - 60_000) }),
    ];

    const served = await expireLapsedSubscription({ ...biz() } as any);
    expect(served).toMatchObject({ plan: "free", subscriptionStatus: "cancelled" });
    expect(biz()).toMatchObject({ plan: "free", subscriptionStatus: "cancelled", cancelAtPeriodEnd: false });
    expect(state.events.map((e) => e.eventType)).toEqual(["subscription.expired"]);

    // Already settled: a second read changes nothing.
    await expireLapsedSubscription({ ...biz() } as any);
    expect(state.events).toHaveLength(1);
  });

  it("keeps Scale on read while the non-renewing period is still paid", async () => {
    const { expireLapsedSubscription } = await import("../lib/subscription-lifecycle");
    state.businesses = [scaleBusiness({ cancelAtPeriodEnd: true })];

    const served = await expireLapsedSubscription({ ...biz() } as any);

    expect(served.plan).toBe("business");
    expect(biz().plan).toBe("business");
    expect(state.events).toHaveLength(0);
  });

  it("does not downgrade a business that re-purchased the same plan after it was read", async () => {
    const { expireLapsedSubscription } = await import("../lib/subscription-lifecycle");
    const lapsed = scaleBusiness({
      subscriptionStatus: "cancelled",
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date(Date.now() - 60_000),
    });
    // Stored row: re-purchased Scale (active, fresh period) after our snapshot.
    state.businesses = [
      scaleBusiness({
        subscriptionStatus: "active",
        cancelAtPeriodEnd: false,
        currentPeriodEnd: new Date(Date.now() + 30 * DAY),
      }),
    ];

    const served = await expireLapsedSubscription({ ...lapsed } as any);

    expect(served.plan).toBe("business");
    expect(biz()).toMatchObject({ plan: "business", subscriptionStatus: "active" });
    expect(state.events).toHaveLength(0);
  });
});


describe("plan change (upgrade/downgrade) double-billing guard", () => {
  const originalEnv = { ...process.env };

  async function disableMock() {
    const { disableSubscription } = await import("../lib/paystack");
    return vi.mocked(disableSubscription);
  }

  beforeEach(async () => {
    process.env.PAYSTACK_SECRET_KEY = SECRET;
    process.env.ENABLE_TEST_BILLING = "1";
    delete process.env.ENABLE_LIVE_BILLING;
    process.env.PAYSTACK_SCALE_PLAN_CODE = SCALE_CODE;
    process.env.PAYSTACK_STARTER_PLAN_CODE = STARTER_CODE;
    state.businesses = [];
    state.events = [];
    state.failNextBusinessUpdate = false;
    state.beforeNextBusinessUpdate = null;
    externalWrites.length = 0;
    (await disableMock()).mockReset();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  // Plan is already Scale (the charge succeeded); the stored code is still Starter's.
  const upgradedBusiness = (o: Row = {}) =>
    scaleBusiness({ billingSubscriptionCode: "SUB_STARTER", billingEmailToken: "tok_starter", ...o });
  const upgradeEvent = () =>
    subEvent("subscription.create", { subscription_code: "SUB_SCALE", email_token: "tok_scale" });

  it("disables the old subscription and links the new one on an upgrade", async () => {
    const disable = await disableMock();
    state.businesses = [upgradedBusiness()];

    const res = await send(await buildApp(), upgradeEvent());

    expect(res.status).toBe(200);
    expect(disable).toHaveBeenCalledTimes(1);
    expect(disable).toHaveBeenCalledWith("SUB_STARTER", "tok_starter");
    expect(biz()).toMatchObject({
      billingSubscriptionCode: "SUB_SCALE",
      billingEmailToken: "tok_scale",
      subscriptionStatus: "active",
    });
  });

  it("returns 500 and changes nothing when the disable call fails, then succeeds on retry", async () => {
    const disable = await disableMock();
    disable.mockRejectedValueOnce(new Error("Paystack unavailable"));
    state.businesses = [upgradedBusiness()];
    const app = await buildApp();

    const first = await send(app, upgradeEvent());
    expect(first.status).toBe(500);
    expect(biz().billingSubscriptionCode).toBe("SUB_STARTER");
    expect(state.events).toHaveLength(0);

    const second = await send(app, upgradeEvent());
    expect(second.status).toBe(200);
    expect(biz().billingSubscriptionCode).toBe("SUB_SCALE");
    expect(disable).toHaveBeenCalledTimes(2);
  });

  it("does not disable anything when the same create event is replayed", async () => {
    const disable = await disableMock();
    state.businesses = [upgradedBusiness()];
    const app = await buildApp();

    await send(app, upgradeEvent());
    disable.mockClear();
    const replay = await send(app, upgradeEvent());

    expect(replay.status).toBe(200);
    expect(disable).not.toHaveBeenCalled();
    expect(biz().billingSubscriptionCode).toBe("SUB_SCALE");
  });

  it("never disables the current subscription when an older create event is replayed", async () => {
    const disable = await disableMock();
    state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_SCALE", billingEmailToken: "tok_scale" })];
    state.events = [{ dedupeKey: "paystack:subscription.create:SUB_STARTER" }];

    const res = await send(
      await buildApp(),
      subEvent("subscription.create", { subscription_code: "SUB_STARTER" }),
    );

    expect(res.status).toBe(200);
    expect(disable).not.toHaveBeenCalled();
    expect(biz().billingSubscriptionCode).toBe("SUB_SCALE");
  });

  it("ignores the old subscription's disable event after the swap", async () => {
    state.businesses = [upgradedBusiness()];
    const app = await buildApp();

    await send(app, upgradeEvent());
    const res = await send(app, subEvent("subscription.disable", { subscription_code: "SUB_STARTER" }));

    expect(res.body).toMatchObject({ processed: false });
    expect(biz()).toMatchObject({ billingSubscriptionCode: "SUB_SCALE", subscriptionStatus: "active" });
  });

  it("makes no disable call on a first purchase", async () => {
    const disable = await disableMock();
    state.businesses = [scaleBusiness()];

    await send(await buildApp(), upgradeEvent());

    expect(disable).not.toHaveBeenCalled();
    expect(biz().billingSubscriptionCode).toBe("SUB_SCALE");
  });

  it("makes no disable call when the old subscription has already ended", async () => {
    const disable = await disableMock();
    state.businesses = [upgradedBusiness()];
    state.events = [{ dedupeKey: "paystack:subscription.disable:SUB_STARTER" }];

    await send(await buildApp(), upgradeEvent());

    expect(disable).not.toHaveBeenCalled();
    expect(biz().billingSubscriptionCode).toBe("SUB_SCALE");
  });

  it("disables the old subscription on a downgrade from Scale to Starter", async () => {
    const disable = await disableMock();
    state.businesses = [
      scaleBusiness({
        plan: "free",
        billingSubscriptionCode: "SUB_SCALE",
        billingEmailToken: "tok_scale",
      }),
    ];

    await send(
      await buildApp(),
      subEvent("subscription.create", {
        subscription_code: "SUB_STARTER",
        plan: { plan_code: STARTER_CODE },
        email_token: "tok_starter",
      }),
    );

    expect(disable).toHaveBeenCalledWith("SUB_SCALE", "tok_scale");
    expect(biz().billingSubscriptionCode).toBe("SUB_STARTER");
  });

  it("does not replace or disable anything when the plan code does not match the business plan", async () => {
    const disable = await disableMock();
    state.businesses = [
      scaleBusiness({ billingSubscriptionCode: "SUB_SCALE", billingEmailToken: "tok_scale" }),
    ];

    const res = await send(
      await buildApp(),
      subEvent("subscription.create", {
        subscription_code: "SUB_OTHER",
        plan: { plan_code: STARTER_CODE },
      }),
    );

    expect(res.body).toMatchObject({ processed: false });
    expect(disable).not.toHaveBeenCalled();
    expect(biz().billingSubscriptionCode).toBe("SUB_SCALE");
  });

  describe("plan-code pairs accepted by the webhook", () => {
    const NEW_STARTER = "PLN_starter_99_test";
    const NEW_SCALE = "PLN_business_399_test";

    afterEach(() => {
      delete process.env.PAYSTACK_STARTER_99_PLAN_CODE;
      delete process.env.PAYSTACK_BUSINESS_399_PLAN_CODE;
    });

    async function createEvent(overrides: Row, planCode: string) {
      const disable = await disableMock();
      state.businesses = [
        scaleBusiness({
          ...overrides,
          billingSubscriptionCode: "SUB_OLD",
          billingEmailToken: "tok_old",
        }),
      ];
      await send(
        await buildApp(),
        subEvent("subscription.create", {
          subscription_code: "SUB_NEW",
          plan: { plan_code: planCode },
          email_token: "tok_new",
        }),
      );
      return disable;
    }

    it.each([
      ["legacy Scale code", SCALE_CODE],
      ["new 399 code", NEW_SCALE],
    ])("accepts the %s for a Scale business when both pairs are set", async (_name, code) => {
      process.env.PAYSTACK_STARTER_99_PLAN_CODE = NEW_STARTER;
      process.env.PAYSTACK_BUSINESS_399_PLAN_CODE = NEW_SCALE;
      const disable = await createEvent({}, code);
      expect(disable).toHaveBeenCalledWith("SUB_OLD", "tok_old");
      expect(biz().billingSubscriptionCode).toBe("SUB_NEW");
    });

    it.each([
      ["legacy Starter code", STARTER_CODE],
      ["new 99 code", NEW_STARTER],
    ])("accepts the %s for a Starter business when both pairs are set", async (_name, code) => {
      process.env.PAYSTACK_STARTER_99_PLAN_CODE = NEW_STARTER;
      process.env.PAYSTACK_BUSINESS_399_PLAN_CODE = NEW_SCALE;
      const disable = await createEvent({ plan: "free" }, code);
      expect(disable).toHaveBeenCalledWith("SUB_OLD", "tok_old");
      expect(biz().billingSubscriptionCode).toBe("SUB_NEW");
    });

    it("works when only the new pair is set", async () => {
      delete process.env.PAYSTACK_SCALE_PLAN_CODE;
      delete process.env.PAYSTACK_STARTER_PLAN_CODE;
      process.env.PAYSTACK_BUSINESS_399_PLAN_CODE = NEW_SCALE;
      await createEvent({}, NEW_SCALE);
      expect(biz().billingSubscriptionCode).toBe("SUB_NEW");
    });

    it("rejects an unrelated plan code and disables nothing", async () => {
      process.env.PAYSTACK_STARTER_99_PLAN_CODE = NEW_STARTER;
      process.env.PAYSTACK_BUSINESS_399_PLAN_CODE = NEW_SCALE;
      const disable = await createEvent({}, "PLN_unrelated");
      expect(disable).not.toHaveBeenCalled();
      expect(biz().billingSubscriptionCode).toBe("SUB_OLD");
    });

    it("rejects the Starter code for a Scale business", async () => {
      process.env.PAYSTACK_STARTER_99_PLAN_CODE = NEW_STARTER;
      process.env.PAYSTACK_BUSINESS_399_PLAN_CODE = NEW_SCALE;
      const disable = await createEvent({}, NEW_STARTER);
      expect(disable).not.toHaveBeenCalled();
      expect(biz().billingSubscriptionCode).toBe("SUB_OLD");
    });
  });
});
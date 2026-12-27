import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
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
  return {
    ...actual,
    verifyTransaction: vi.fn(),
    disableSubscription: vi.fn(),
    fetchSubscriptionEmailToken: vi.fn(),
  };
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

  describe("plan change supersedes the old subscription", () => {
    async function verifyScale(app: express.Express, ref = "olyxee_biz_1_up") {
      const { verifyTransaction } = await import("../lib/paystack");
      vi.mocked(verifyTransaction).mockResolvedValue({
        status: "success",
        reference: ref,
        amountMinor: 99900,
        currency: "ZAR",
        customerCode: "CUS_1",
        metadata: { businessId: "biz_1", plan: "business" },
      });
      return request(app).get(`/billing/verify/${ref}`);
    }
    const starterBusiness = (o: Row = {}) =>
      scaleBusiness({
        plan: "free",
        billingSubscriptionCode: "SUB_OLD",
        billingEmailToken: "tok_old",
        ...o,
      });

    beforeEach(async () => {
      const ps = await import("../lib/paystack");
      vi.mocked(ps.disableSubscription).mockReset().mockResolvedValue(undefined);
      vi.mocked(ps.fetchSubscriptionEmailToken).mockReset().mockResolvedValue("tok_fetched");
    });

    it("disables the old Starter subscription when Scale is activated", async () => {
      const { disableSubscription } = await import("../lib/paystack");
      state.businesses = [starterBusiness()];

      const res = await verifyScale(await buildApp());

      expect(res.body).toEqual({ status: "success", activated: true });
      expect(disableSubscription).toHaveBeenCalledTimes(1);
      expect(disableSubscription).toHaveBeenCalledWith("SUB_OLD", "tok_old");
      expect(biz()).toMatchObject({
        plan: "business",
        subscriptionStatus: "active",
        billingSubscriptionCode: null,
        billingEmailToken: null,
        cancelAtPeriodEnd: false,
      });
    });

    it("ignores the disable/not_renew events Paystack sends back for the old code", async () => {
      // Re-buying the same plan is the dangerous case: the old subscription's
      // events carry the SAME plan code as the business, so they would match
      // it by customer and cancel the plan that was just paid for.
      state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_OLD", billingEmailToken: "tok_old" })];
      const app = await buildApp();
      await verifyScale(app);

      const old = { subscription_code: "SUB_OLD", plan: { plan_code: SCALE_CODE } };
      const a = await send(app, subEvent("subscription.not_renew", old));
      const b = await send(app, subEvent("subscription.disable", old));

      expect(a.body).toMatchObject({ received: true, changed: false });
      expect(b.body).toMatchObject({ received: true, changed: false });
      expect(biz()).toMatchObject({
        plan: "business",
        subscriptionStatus: "active",
        cancelAtPeriodEnd: false,
      });
      expect(biz().subscriptionCancelledAt).toBeNull();
    });

    it("links the new subscription afterwards and a later cancellation still works", async () => {
      state.businesses = [starterBusiness()];
      const app = await buildApp();
      await verifyScale(app);

      const created = await send(app, subEvent("subscription.create", { subscription_code: "SUB_NEW" }));
      expect(created.body).toMatchObject({ processed: true, changed: true });
      expect(biz().billingSubscriptionCode).toBe("SUB_NEW");

      await send(app, subEvent("subscription.not_renew", { subscription_code: "SUB_NEW" }));
      expect(biz()).toMatchObject({ plan: "business", cancelAtPeriodEnd: true });
    });

    it("reads the email token from Paystack when none is stored", async () => {
      const { disableSubscription, fetchSubscriptionEmailToken } = await import("../lib/paystack");
      state.businesses = [starterBusiness({ billingEmailToken: null })];

      await verifyScale(await buildApp());

      expect(fetchSubscriptionEmailToken).toHaveBeenCalledWith("SUB_OLD");
      expect(disableSubscription).toHaveBeenCalledWith("SUB_OLD", "tok_fetched");
    });

    it("keeps the new plan active when Paystack refuses to disable the old subscription", async () => {
      const { disableSubscription } = await import("../lib/paystack");
      vi.mocked(disableSubscription).mockRejectedValue(new Error("Paystack unavailable"));
      state.businesses = [starterBusiness()];

      const res = await verifyScale(await buildApp());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "success", activated: true });
      expect(biz()).toMatchObject({ plan: "business", subscriptionStatus: "active" });
    });

    it("does nothing when there is no earlier subscription", async () => {
      const { disableSubscription } = await import("../lib/paystack");
      state.businesses = [starterBusiness({ billingSubscriptionCode: null, billingEmailToken: null })];

      await verifyScale(await buildApp());

      expect(disableSubscription).not.toHaveBeenCalled();
      expect(biz().plan).toBe("business");
    });

    it("does not touch an earlier subscription that has already ended", async () => {
      const { disableSubscription } = await import("../lib/paystack");
      state.businesses = [starterBusiness()];
      state.events = [{ dedupeKey: "paystack:subscription.not_renew:SUB_OLD" }];

      await verifyScale(await buildApp());

      expect(disableSubscription).not.toHaveBeenCalled();
    });

    it("does not disable the subscription the payment itself belongs to", async () => {
      const { disableSubscription } = await import("../lib/paystack");
      state.businesses = [scaleBusiness({ billingSubscriptionCode: "SUB_1" })];

      await send(await buildApp(), {
        event: "charge.success",
        data: {
          reference: "olyxee_biz_1_same",
          amount: 99900,
          currency: "ZAR",
          metadata: { businessId: "biz_1", plan: "business" },
          customer: { customer_code: "CUS_1" },
          subscription: { subscription_code: "SUB_1" },
        },
      });

      expect(disableSubscription).not.toHaveBeenCalled();
    });

    it("disables the old subscription only once when the payment is verified twice", async () => {
      const { disableSubscription } = await import("../lib/paystack");
      state.businesses = [starterBusiness()];
      const app = await buildApp();

      await verifyScale(app);
      const again = await verifyScale(app);

      expect(again.body).toEqual({ status: "success", activated: false });
      expect(disableSubscription).toHaveBeenCalledTimes(1);
    });

    it("does not disable anything when the activation transaction fails", async () => {
      const { disableSubscription } = await import("../lib/paystack");
      state.businesses = [starterBusiness()];
      state.failNextBusinessUpdate = true;

      const res = await verifyScale(await buildApp());

      expect(res.status).toBe(502);
      expect(disableSubscription).not.toHaveBeenCalled();
      expect(biz()).toMatchObject({ plan: "free", billingSubscriptionCode: "SUB_OLD" });
      expect(state.events).toHaveLength(0);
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

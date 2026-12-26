import express from "express";
import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock("@workspace/db", () => ({
  db: fake,
  auditLogsTable: {},
  inboundEmailMessagesTable: { id: "id" },
  quoteRequestsTable: {},
  workspaceEmailConnectionsTable: {},
}));
vi.mock("../lib/auth", () => ({ requireAuth: vi.fn() }));
import router from "../routes/rfq-email";

const app = express();
app.use(express.json(), router);
const secret = "a-test-secret-used-only-in-unit-tests";

afterEach(() => {
  vi.unstubAllEnvs();
  fake.transaction.mockReset();
});

it("rejects unauthorized email before database access", async () => {
  vi.stubEnv("RFQ_INGEST_SECRET", secret);
  await request(app).post("/internal/rfq-email").send({}).expect(401);
  expect(fake.transaction).not.toHaveBeenCalled();
});

it("rejects malformed deliveries before database access", async () => {
  vi.stubEnv("RFQ_INGEST_SECRET", secret);
  await request(app).post("/internal/rfq-email").set("Authorization", `Bearer ${secret}`).send({}).expect(400);
  expect(fake.transaction).not.toHaveBeenCalled();
});

it.each([true, false])("creates an RFQ only once (first delivery: %s)", async first => {
  vi.stubEnv("RFQ_INGEST_SECRET", secret);
  const writes = vi.fn().mockImplementationOnce(() => ({
    onConflictDoNothing: () => ({ returning: async () => first ? [{ id: "message" }] : [] }),
  })).mockResolvedValue(undefined);
  fake.transaction.mockImplementation(async run => run({
    query: { workspaceEmailConnectionsTable: { findFirst: async () => ({ businessId: "workspace-a" }) } },
    insert: () => ({ values: writes }),
  }));
  await request(app).post("/internal/rfq-email").set("Authorization", `Bearer ${secret}`).send({
    messageId: "example", recipient: "inbox@inbound.freightics.olyxee.com", sender: "sender@example.com",
    subject: "Freight enquiry", body: "Please quote this shipment.",
  }).expect(204);
  expect(writes).toHaveBeenCalledTimes(first ? 3 : 1);
  if (first) expect(writes).toHaveBeenNthCalledWith(2, expect.objectContaining({ businessId: "workspace-a", source: "email" }));
});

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
vi.mock("../lib/auth", () => ({ requireAuth: vi.fn(), requireMinimumRole: () => vi.fn() }));
import router from "../routes/rfq-email";

const app = express();
app.use(express.json(), router);
const secret = "a-test-secret-used-only-in-unit-tests";

afterEach(() => {
  vi.unstubAllEnvs();
  fake.transaction.mockReset();
});

it("verifies a test enquiry only through the inbox resolved by SES", async () => {
  vi.stubEnv("RFQ_INGEST_SECRET", secret);
  const set = vi.fn(() => ({ where: vi.fn() }));
  const writes = vi.fn().mockImplementationOnce(() => ({
    onConflictDoNothing: () => ({ returning: async () => [{ id: "message" }] }),
  }));
  fake.transaction.mockImplementation(async run => run({
    query: { workspaceEmailConnectionsTable: { findFirst: async () => ({ id: "inbox-b", businessId: "workspace-b" }) } },
    insert: () => ({ values: writes }),
    update: () => ({ set }),
  }));
  await request(app).post("/internal/rfq-email").set("Authorization", `Bearer ${secret}`).send({
    messageId: "test-setup", recipient: "inbox@inbound.freightics.olyxee.com", sender: "sender@example.com",
    subject: "Freight enquiry", body: "FREIGHTICS-a752b6d7-1fa0-4384-ba39-4e8ad5c5496c",
  }).expect(204);
  expect(writes).toHaveBeenNthCalledWith(2, expect.objectContaining({ businessId: "workspace-b", source: "email" }));
  expect(set).toHaveBeenCalledWith(expect.objectContaining({ status: "verified", verificationTokenHash: null }));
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

it("prefills website enquiries from the submitted fields ahead of the mail sender", async () => {
  const { extractEnquiryDetails } = await import("../lib/rfq-extraction");
  expect(extractEnquiryDetails("Full name: Jane Smith\nEmail address: jane@example.com\nOrigin: Durban\nDestination: London\nFreight mode: Sea freight\nGross weight: 120 kg", {
    name: "Website robot", email: "forms@example.com", forwarded: true,
  })).toMatchObject({ name: "Jane Smith", email: "jane@example.com", origin: "Durban", destination: "London", transportMode: "SEA", weight: "120 kg" });
  expect(extractEnquiryDetails("Cargo description: Clothing", { email: "forms@example.com" }).email).toBeUndefined();
});

it("recognises the FreightShift form and explicitly marked website enquiries", async () => {
  const { enquiryEmailSource } = await import("../lib/rfq-extraction");
  expect(enquiryEmailSource("Fwd: New FreightShift Quote Request", "Name: Jane")).toBe("website");
  expect(enquiryEmailSource("Freight enquiry", "RFQ Source: Website")).toBe("website");
  expect(enquiryEmailSource("Freight enquiry", "Can you quote the shipment?")).toBe("email");
});

it("reads the FreightShift form's Mode and Goods labels", async () => {
  const { extractEnquiryDetails, enquiryEmailSource } = await import("../lib/rfq-extraction");
  expect(extractEnquiryDetails("Name: Jane Smith\nMode: Sea Freight\nCargo type: LCL\nGoods: Cotton shirts", {}))
    .toMatchObject({ cargoType: "Cotton shirts", transportMode: "SEA" });
  expect(extractEnquiryDetails("Mode: Air Freight\nCargo type: Machinery", {}))
    .toMatchObject({ cargoType: "Machinery", transportMode: "AIR" });
  expect(enquiryEmailSource("New Quote Request — Jane Smith (Air Freight)", "")).toBe("website");
});

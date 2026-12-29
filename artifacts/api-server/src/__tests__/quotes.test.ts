import { describe, it, expect, vi } from "vitest";
import express from "express";
import request from "supertest";

const mocks = vi.hoisted(() => ({ customer: vi.fn(), transaction: vi.fn(), invoiceEmail: vi.fn(), ownerEmail: vi.fn(), execute: vi.fn(async () => ({ rows: [] as { timing: string }[] })) }));
vi.mock("@workspace/db",()=>({
  db:{query:{customersTable:{findFirst:mocks.customer}},transaction:mocks.transaction,execute:mocks.execute},
  customersTable:{},quotesTable:{},quoteRequestsTable:{},quoteLineItemsTable:{},quoteRevisionsTable:{},
  quoteEventsTable:{},businessesTable:{},usersTable:{},ordersTable:{},invoicesTable:{},trackingEventsTable:{},
}));
vi.mock("../lib/email", () => ({ sendInvoiceEmail: mocks.invoiceEmail, sendQuotationEmail: mocks.ownerEmail }));
vi.mock("../lib/auth",()=>({requireAuth:(req:any,_res:any,next:any)=>{req.businessId="workspace-a";req.userId="operator";next()},requireMinimumRole:()=> (_req:any,_res:any,next:any)=>next()}));
import routes from "../routes/quotes";
const app=express();app.use(express.json());app.use(routes);
describe("quotation write boundaries",()=>{
 it("requires explicit customer-link confirmation",async()=>{
   mocks.transaction.mockClear();
   const result=await request(app).post("/quotes/requests/example/customer").send({customerId:"customer"});
   expect(result.status).toBe(400);expect(mocks.transaction).not.toHaveBeenCalled();
 });
 it("rejects empty charges before any database transaction",async()=>{
   mocks.transaction.mockClear();
   const result=await request(app).post("/quotes").send({customerId:"customer",items:[]});
   expect(result.status).toBe(400);expect(mocks.transaction).not.toHaveBeenCalled();
 });
 it("rejects a customer not found in the workspace",async()=>{
   mocks.customer.mockResolvedValue(undefined);mocks.transaction.mockClear();
   const result=await request(app).post("/quotes").send({customerId:"foreign-customer",items:[{description:"Freight",quantity:1,unitPrice:100}]});
   expect(result.status).toBe(404);expect(mocks.transaction).not.toHaveBeenCalled();
 });
 it("does not claim delivery for a missing quotation",async()=>{
   mocks.transaction.mockImplementationOnce(run => run({
     select: () => ({ from: () => ({ where: () => ({ for: async () => [] }) }) }),
   }));
   const result=await request(app).post("/quotes/example/send");
   expect(result.status).toBe(404);expect(result.body.status).toBeUndefined();
 });
 it("archives an issued quotation and revokes its client link",async()=>{
   const update = vi.fn(() => ({ where: async () => undefined }));
   const audit = vi.fn();
   mocks.transaction.mockImplementationOnce(run => run({
     select: () => ({ from: () => ({ where: () => ({ for: async () => [{ id: "example", status: "sent" }] }) }) }),
     update: () => ({ set: update }),
     insert: () => ({ values: audit }),
   }));
   const result = await request(app).post("/quotes/example/archive");
   expect(result.status).toBe(200);
   expect(update).toHaveBeenCalledWith(expect.objectContaining({
     status: "archived", acceptanceTokenHash: null, acceptanceTokenExpiresAt: null,
   }));
   expect(audit).toHaveBeenCalledWith(expect.objectContaining({ type: "archived", businessId: "workspace-a" }));
 });
 it.each(["accepted", "converted"])("retains %s quotations", async status => {
   const update = vi.fn();
   mocks.transaction.mockImplementationOnce(run => run({
     select: () => ({ from: () => ({ where: () => ({ for: async () => [{ id: "example", status }] }) }) }),
     update,
   }));
   const result = await request(app).post("/quotes/example/archive");
   expect(result.status).toBe(409);
   expect(update).not.toHaveBeenCalled();
 });
 it.each(["acceptance", "arrival"])("creates the invoice and follows %s invoice timing", async timing => {
   mocks.execute.mockResolvedValueOnce({ rows: [{ timing }] });
   mocks.invoiceEmail.mockClear();
   const queue = vi.fn();
   const values = vi.fn(async (_row: Record<string, unknown>) => undefined);
   const linkInvoice = vi.fn(() => ({ where: async () => undefined }));
   const update = { set: () => ({ where: () => ({ returning: async () => [{
     id: "quote", reference: "Q-1", status: "accepted", businessId: "workspace-a", customerId: "client",
     version: "1", subtotal: "125.00", total: "125.00", currency: "ZAR",
   }] }) }) };
   mocks.transaction.mockImplementationOnce(run => run({
     update: vi.fn().mockReturnValueOnce(update).mockReturnValueOnce({ set: linkInvoice }),
     insert: () => ({ values }),
     execute: queue,
     select: () => ({ from: () => ({ where: async () => [{ email: "owner@example.com" }] }) }),
     query: {
       customersTable: { findFirst: async () => ({ id: "client", email: "client@example.com" }) },
       businessesTable: { findFirst: async () => ({ id: "workspace-a", name: "Forwarder", invoiceLegalName: "Forwarder", invoiceAddress: "Durban" }) },
       quoteRevisionsTable: { findFirst: async () => undefined },
     },
   }));
   mocks.invoiceEmail.mockResolvedValue({ success: false });
   const result = await request(app).post("/public/quotes/quote/token/decision").send({ decision: "accepted" });
   expect(result.body).toEqual({ status: "accepted" });
   const shipmentIndex = values.mock.calls.findIndex(([row]) => Boolean(row.trackingId));
   const invoiceIndex = values.mock.calls.findIndex(([row]) => Boolean(row.invoiceNumber));
   expect(shipmentIndex).toBeGreaterThanOrEqual(0);
   expect(invoiceIndex).toBeGreaterThan(shipmentIndex);
   expect(values.mock.calls[shipmentIndex][0]).not.toHaveProperty("invoiceId");
   expect(linkInvoice).toHaveBeenCalledWith(expect.objectContaining({
     invoiceId: values.mock.calls[invoiceIndex][0].id, billingStatus: "INVOICED",
   }));
   expect(linkInvoice.mock.invocationCallOrder[0]).toBeGreaterThan(values.mock.invocationCallOrder[invoiceIndex]);
   expect(values).toHaveBeenCalledWith(expect.objectContaining({ total: "125.00", status: "draft", customerId: "client" }));
   expect(values.mock.calls[shipmentIndex][0]).toHaveProperty("billingType", timing === "arrival" ? "POSTPAID" : "PREPAID");
   if (timing === "arrival") {
     expect(queue).toHaveBeenCalledOnce();
     expect(mocks.invoiceEmail).not.toHaveBeenCalled();
     expect(mocks.ownerEmail).toHaveBeenCalledWith(expect.objectContaining({ recipient: "owner@example.com", text: expect.stringContaining("reaches its destination") }));
   } else {
     expect(queue).not.toHaveBeenCalled();
     expect(mocks.invoiceEmail).toHaveBeenCalledWith(expect.objectContaining({ customerEmail: "client@example.com", total: 125 }));
     expect(mocks.ownerEmail).toHaveBeenCalledWith(expect.objectContaining({ recipient: "owner@example.com", text: expect.stringContaining("remains a draft") }));
   }
 });
 it("returns success on a repeated acceptance without creating or sending another invoice", async () => {
   const insert = vi.fn();
   mocks.invoiceEmail.mockClear();
   mocks.transaction.mockImplementationOnce(run => run({
     update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
     query: { quotesTable: { findFirst: async () => ({ id: "quote", status: "accepted" }) } },
     insert,
   }));
   const result = await request(app).post("/public/quotes/quote/token/decision").send({ decision: "accepted" });
   expect(result.body).toEqual({ status: "accepted" });
   expect(insert).not.toHaveBeenCalled();
   expect(mocks.invoiceEmail).not.toHaveBeenCalled();
 });
});

it.each([
  { label: "new enquiry", clients: [], linkedId: null, review: false },
  { label: "exact match", clients: [{ id: "existing", fullName: "Jane Smith", email: "jane@example.com" }], linkedId: "existing", review: false },
  { label: "ambiguous match", clients: [{ id: "existing", fullName: "Jane Smith", email: "other@example.com" }], linkedId: null, review: true },
])("issues or requests review for a $label without creating a client", async ({ clients, linkedId, review }) => {
  const set = vi.fn(() => ({ where: async () => undefined }));
  const insert = vi.fn(() => ({ values: async () => undefined }));
  mocks.ownerEmail.mockClear();
  mocks.ownerEmail.mockResolvedValueOnce({ success: true, messageId: "test-message" });
  const select = vi.fn()
    .mockReturnValueOnce({ from: () => ({ where: () => ({ for: async () => [{ id: "quote", customerId: null, status: "draft", total: "100", version: "1", reference: "Q-1" }] }) }) })
    .mockReturnValueOnce({ from: () => ({ where: async () => clients }) })
    .mockReturnValueOnce({ from: () => ({ where: async () => [{ description: "Freight" }] }) });
  mocks.transaction.mockImplementationOnce(run => run({
    select, insert, update: () => ({ set }),
    query: {
      businessesTable: { findFirst: async () => ({ name: "Forwarder" }) },
      quoteRevisionsTable: { findFirst: async () => ({ snapshot: { shipmentDetails: { name: "Jane Smith", email: "jane@example.com" } } }) },
    },
  }));
  const result = await request(app).post("/quotes/quote/send").expect(200);
  if (review) {
    expect(result.body.review).toHaveLength(1);
    expect(mocks.ownerEmail).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  } else {
    expect(result.body.status).toBe("sent");
    expect(mocks.ownerEmail).toHaveBeenCalledWith(expect.objectContaining({ recipient: "jane@example.com" }));
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ customerId: linkedId }));
    expect(insert).toHaveBeenCalledOnce();
  }
});

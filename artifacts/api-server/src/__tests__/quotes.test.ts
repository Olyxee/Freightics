import { describe, it, expect, vi } from "vitest";
import express from "express";
import request from "supertest";

const mocks = vi.hoisted(() => ({ customer: vi.fn(), transaction: vi.fn() }));
vi.mock("@workspace/db",()=>({db:{query:{customersTable:{findFirst:mocks.customer}},transaction:mocks.transaction},customersTable:{},quotesTable:{},quoteRequestsTable:{},quoteLineItemsTable:{},quoteRevisionsTable:{},quoteEventsTable:{}}));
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
});

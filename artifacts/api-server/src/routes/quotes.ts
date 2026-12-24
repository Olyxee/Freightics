import crypto from "node:crypto";
import { Router } from "express";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, quoteEventsTable, quoteLineItemsTable, quoteRequestsTable, quoteRevisionsTable, quotesTable, customersTable } from "@workspace/db";
import { requireAuth, requireMinimumRole } from "../lib/auth";
import { generateId } from "../lib/id";

const router = Router();
const CreateRequest = z.object({ customerId: z.string().optional(), subject: z.string().max(300).optional(), originalBody: z.string().max(100_000).optional(), source: z.enum(["manual", "email", "website"]).default("manual"), extractedData: z.record(z.string(), z.unknown()).default({}), missingInformation: z.array(z.string()).default([]) });
const CreateQuote = z.object({ requestId: z.string(), customerId: z.string(), currency: z.string().length(3).default("ZAR"), validUntil: z.coerce.date().optional(), terms: z.string().max(10_000).optional(), estimatedCost: z.coerce.number().nonnegative().default(0), items: z.array(z.object({ description: z.string().min(1).max(500), quantity: z.coerce.number().positive().default(1), unitPrice: z.coerce.number().nonnegative(), category: z.string().max(80).default("freight") })).min(1) });

router.get("/quotes", requireAuth, async (req, res) => {
  const businessId = (req as any).businessId as string;
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const rows = await db.select().from(quotesTable).where(status ? and(eq(quotesTable.businessId, businessId), eq(quotesTable.status, status as any)) : eq(quotesTable.businessId, businessId)).orderBy(desc(quotesTable.updatedAt));
  res.json({ data: rows });
});

router.get("/quotes/requests", requireAuth, async (req, res) => {
  const businessId = (req as any).businessId as string;
  res.json({ data: await db.select().from(quoteRequestsTable).where(eq(quoteRequestsTable.businessId, businessId)).orderBy(desc(quoteRequestsTable.createdAt)) });
});

router.post("/quotes/requests", requireAuth, requireMinimumRole("staff"), async (req, res) => {
  const parsed = CreateRequest.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid quotation request", details: parsed.error.issues }); return; }
  const businessId = (req as any).businessId as string;
  const row = { id: generateId(), businessId, customerId: parsed.data.customerId ?? null, source: parsed.data.source, subject: parsed.data.subject ?? null, originalBody: parsed.data.originalBody ?? null, extractedData: parsed.data.extractedData, missingInformation: parsed.data.missingInformation, status: "request" as const };
  const [created] = await db.insert(quoteRequestsTable).values(row).returning();
  res.status(201).json(created);
});

router.post("/quotes", requireAuth, requireMinimumRole("admin"), async (req, res) => {
  const parsed = CreateQuote.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid quotation", details: parsed.error.issues }); return; }
  const businessId = (req as any).businessId as string, userId = (req as any).userId as string;
  const request = await db.query.quoteRequestsTable.findFirst({ where: and(eq(quoteRequestsTable.id, parsed.data.requestId), eq(quoteRequestsTable.businessId, businessId)) });
  if (!request) { res.status(404).json({ error: "Quotation request not found" }); return; }
  const reference = `Q-${new Date().getUTCFullYear()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const subtotal = parsed.data.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const [quote] = await db.transaction(async (tx) => {
    const [q] = await tx.insert(quotesTable).values({ id: generateId(), businessId, requestId: request.id, customerId: parsed.data.customerId, reference, currency: parsed.data.currency.toUpperCase(), subtotal: subtotal.toFixed(2), total: subtotal.toFixed(2), estimatedCost: parsed.data.estimatedCost.toFixed(2), validUntil: parsed.data.validUntil ?? null, terms: parsed.data.terms ?? null, createdBy: userId }).returning();
    await tx.insert(quoteLineItemsTable).values(parsed.data.items.map((item) => ({ id: generateId(), quoteId: q.id, description: item.description, quantity: item.quantity.toFixed(3), unitPrice: item.unitPrice.toFixed(2), amount: (item.quantity * item.unitPrice).toFixed(2), category: item.category })));
    await tx.insert(quoteRevisionsTable).values({ id: generateId(), quoteId: q.id, version: "1", snapshot: parsed.data, createdBy: userId });
    await tx.insert(quoteEventsTable).values({ id: generateId(), quoteId: q.id, businessId, type: "created", actorId: userId });
    return [q];
  });
  res.status(201).json(quote);
});

router.post("/quotes/:id/send", requireAuth, requireMinimumRole("admin"), async (req, res) => {
  const businessId = (req as any).businessId as string;
  const token = crypto.randomBytes(32).toString("base64url");
  const [quote] = await db.update(quotesTable).set({ status: "sent", acceptanceTokenHash: crypto.createHash("sha256").update(token).digest("hex"), acceptanceTokenExpiresAt: new Date(Date.now() + 7 * 86_400_000), updatedAt: new Date() }).where(and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.businessId, businessId))).returning();
  if (!quote) { res.status(404).json({ error: "Quote not found" }); return; }
  res.json({ ...quote, communication: "queued", acceptanceToken: token });
});

router.get("/public/quotes/:id/:token", async (req, res) => {
  const hash = crypto.createHash("sha256").update(String(req.params.token)).digest("hex");
  const quote = await db.query.quotesTable.findFirst({ where: and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.acceptanceTokenHash, hash)) });
  if (!quote || !quote.acceptanceTokenExpiresAt || quote.acceptanceTokenExpiresAt < new Date()) { res.status(404).json({ error: "Quote link expired or invalid" }); return; }
  res.json({ id: quote.id, reference: quote.reference, status: quote.status, total: quote.total, currency: quote.currency, validUntil: quote.validUntil, terms: quote.terms });
});

router.post("/public/quotes/:id/:token/decision", async (req, res) => {
  const decision = z.enum(["accepted", "changes_requested", "rejected"]).safeParse(req.body?.decision);
  if (!decision.success) { res.status(400).json({ error: "Decision must be accepted, changes_requested, or rejected" }); return; }
  const hash = crypto.createHash("sha256").update(String(req.params.token)).digest("hex");
  const [quote] = await db.update(quotesTable).set({ status: decision.data, acceptedAt: decision.data === "accepted" ? new Date() : null, updatedAt: new Date() }).where(and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.acceptanceTokenHash, hash), eq(quotesTable.status, "sent"))).returning();
  if (!quote) { res.status(409).json({ error: "Quote is no longer available for a decision" }); return; }
  await db.insert(quoteEventsTable).values({ id: generateId(), quoteId: quote.id, businessId: quote.businessId, type: decision.data, metadata: { message: req.body?.message ?? null } });
  res.json({ status: quote.status });
});

export default router;

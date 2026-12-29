import { enquiryEmailSource, extractEnquiryDetails } from "../lib/rfq-extraction";
import crypto from "node:crypto";
import { Router } from "express";
import { and, desc, eq, gt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, quoteEventsTable, quoteLineItemsTable, quoteRequestsTable, quoteRevisionsTable, quotesTable, customersTable } from "@workspace/db";
import { requireAuth, requireMinimumRole } from "../lib/auth";
import { generateId, generateTrackingId, resolveTrackingPrefix } from "../lib/id";
import { businessesTable, invoicesTable, ordersTable, trackingEventsTable, usersTable } from "@workspace/db";
import { sendInvoiceEmail, sendQuotationEmail } from "../lib/email";
import { auditLogsTable } from "@workspace/db";
import { documentExpiry, documentRetentionDays } from "../lib/document-retention";
import { invoiceDueDate, quotationInvoiceTiming } from "../lib/arrival-invoicing";

const router = Router();
async function quotationValidityDays(businessId: string) {
  try {
    const result = await db.execute<{ days: number }>(sql`SELECT days FROM quotation_validity_settings WHERE business_id = ${businessId}`);
    return result.rows[0]?.days ?? 30;
  } catch (error) {
    const failure = error as { code?: string; cause?: { code?: string } };
    if ((failure.cause?.code ?? failure.code) === "42P01") return 30;
    throw error;
  }
}

router.get("/settings/quotation-validity", requireAuth, async (req, res) => {
  res.json({ days: await quotationValidityDays((req as any).businessId) });
});
router.put("/settings/quotation-validity", requireAuth, requireMinimumRole("owner"), async (req, res) => {
  const days = z.number().int().min(1).max(365).safeParse(req.body?.days);
  if (!days.success) { res.status(400).json({ error: "Enter a validity period between 1 and 365 days." }); return; }
  await db.execute(sql`INSERT INTO quotation_validity_settings (business_id, days)
    VALUES (${(req as any).businessId}, ${days.data}) ON CONFLICT (business_id) DO UPDATE SET days = EXCLUDED.days`);
  res.json({ days: days.data });
});

router.get("/settings/quotation-invoice-timing", requireAuth, async (req, res) => {
  res.json({ timing: await quotationInvoiceTiming((req as any).businessId) });
});
router.put("/settings/quotation-invoice-timing", requireAuth, requireMinimumRole("owner"), async (req, res) => {
  const timing = z.enum(["acceptance", "arrival"]).safeParse(req.body?.timing);
  if (!timing.success) { res.status(400).json({ error: "Choose when to send the invoice." }); return; }
  await db.execute(sql`INSERT INTO quotation_invoice_settings (business_id, timing)
    VALUES (${(req as any).businessId}, ${timing.data}) ON CONFLICT (business_id) DO UPDATE SET timing = EXCLUDED.timing`);
  res.json({ timing: timing.data });
});
router.get("/orders/:id/documents", requireAuth, async (req, res) => {
  const businessId = (req as any).businessId as string;
  const order = await db.query.ordersTable.findFirst({
    where: and(eq(ordersTable.id, String(req.params.id)), eq(ordersTable.businessId, businessId)),
  });
  if (!order) { res.status(404).json({ error: "Job not found" }); return; }
  const quotations = await db.select({
    id: quotesTable.id, reference: quotesTable.reference, requestId: quoteRequestsTable.id,
    attachments: quoteRequestsTable.attachments, receivedAt: quoteRequestsTable.createdAt,
  }).from(quotesTable)
    .leftJoin(quoteRequestsTable, and(eq(quoteRequestsTable.id, quotesTable.requestId), eq(quoteRequestsTable.businessId, businessId)))
    .where(and(eq(quotesTable.businessId, businessId), or(
      eq(quotesTable.convertedOrderId, order.id),
      sql`exists (select 1 from ${quoteEventsTable} where ${quoteEventsTable.quoteId} = ${quotesTable.id}
        and ${quoteEventsTable.businessId} = ${businessId} and ${quoteEventsTable.type} = 'invoice_created'
        and ${quoteEventsTable.metadata}->>'orderId' = ${order.id})`,
    )));
  const invoice = order.invoiceId ? await db.query.invoicesTable.findFirst({
    where: and(eq(invoicesTable.id, order.invoiceId), eq(invoicesTable.businessId, businessId)),
    columns: { id: true, invoiceNumber: true },
  }) : null;
  const days = await documentRetentionDays(businessId);
  res.set("Cache-Control", "private, no-store").json({
    days,
    invoice,
    quotations: quotations.map(({ id, reference }) => ({ id, reference })),
    files: [...new Map(quotations.flatMap(quote => (quote.attachments ?? []).flatMap((file, index) =>
      quote.requestId && quote.receivedAt && file.storageKey && documentExpiry(quote.receivedAt, days).getTime() > Date.now() ? [[`${quote.requestId}:${index}`, {
        name: file.name, expiresAt: documentExpiry(quote.receivedAt, days), url: `/api/quotes/requests/${encodeURIComponent(quote.requestId)}/attachments/${index}`,
      }] as const] : [],
    ))).values()],
  });
});
router.put("/settings/document-retention", requireAuth, requireMinimumRole("owner"), async (req, res) => {
  const parsed = z.number().int().min(1).max(90).safeParse(req.body?.days);
  if (!parsed.success) { res.status(400).json({ error: "Enter a retention period between 1 and 90 days." }); return; }
  const businessId = (req as any).businessId as string;
  await db.transaction(async tx => {
    await tx.execute(sql`INSERT INTO shipment_document_retention (business_id, days) VALUES (${businessId}, ${parsed.data})
      ON CONFLICT (business_id) DO UPDATE SET days = EXCLUDED.days`);
    await tx.insert(auditLogsTable).values({
      id: generateId(), businessId, userId: (req as any).userId, entityType: "business",
      entityId: businessId, action: "UPDATE_DOCUMENT_RETENTION", metadata: { days: parsed.data },
    });
  });
  res.json({ days: parsed.data });
});
const documentFields = z.object({
  companyName: z.string().optional(), email: z.string().optional(), origin: z.string().optional(),
  destination: z.string().optional(), transportMode: z.string().optional(), cargoType: z.string().optional(),
  name: z.string().optional(), phone: z.string().optional(), address: z.string().optional(), incoterm: z.string().optional(), weight: z.string().optional(), dimensions: z.string().optional(), serviceRequired: z.string().optional(),
});
function quotationDetails(snapshot: unknown) {
  return documentFields.safeParse((snapshot as { shipmentDetails?: unknown } | undefined)?.shipmentDetails ?? {}).data ?? {};
}
const CreateRequest = z.object({ customerId: z.string().optional(), subject: z.string().max(300).optional(), originalBody: z.string().max(100_000).optional(), source: z.enum(["manual", "email", "website"]).default("manual"), extractedData: z.record(z.string(), z.unknown()).default({}), missingInformation: z.array(z.string()).default([]) });
const CreateQuote = z.object({ requestId: z.string(), customerId: z.string().nullable().optional(), shipmentDetails: z.record(z.string(), z.string().max(10000)).default({}), currency: z.literal("ZAR").default("ZAR"), validUntil: z.coerce.date().optional(), terms: z.string().max(10_000).optional(), estimatedCost: z.coerce.number().nonnegative().default(0), items: z.array(z.object({ description: z.string().trim().min(1).max(500), quantity: z.coerce.number().positive().max(1000000).default(1), unitPrice: z.coerce.number().nonnegative().max(100000000), category: z.string().max(80).default("freight") })).min(1).max(200) });

function normalize(value: unknown): string { return String(value ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, ""); }
function similarity(a: unknown, b: unknown): number { const x = normalize(a), y = normalize(b); if (!x || !y) return 0; if (x === y) return 1; if (x.includes(y) || y.includes(x)) return .82; const common = [...new Set(x)].filter(ch => y.includes(ch)).length; return common / Math.max(new Set(x).size, new Set(y).size); }

router.get("/quotes", requireAuth, async (req, res) => {
  const businessId = (req as any).businessId as string;
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const rows = await db.select().from(quotesTable).where(status ? and(eq(quotesTable.businessId, businessId), eq(quotesTable.status, status as any)) : eq(quotesTable.businessId, businessId)).orderBy(desc(quotesTable.updatedAt));
  const completed = rows.some(quote => quote.status === "accepted" || quote.status === "converted" || quote.status === "archived");
  const links = completed ? await db.execute<{ quote_id: string; order_id: string | null; invoice_id: string | null }>(sql`
    SELECT DISTINCT ON (q.id) q.id AS quote_id, o.id AS order_id, i.id AS invoice_id
    FROM quotes q
    LEFT JOIN quote_events e ON e.quote_id = q.id AND e.business_id = q.business_id AND e.type = 'invoice_created'
    LEFT JOIN orders o ON o.business_id = q.business_id AND o.id = COALESCE(q.converted_order_id, e.metadata->>'orderId')
    LEFT JOIN invoices i ON i.business_id = q.business_id AND i.order_id = o.id
    WHERE q.business_id = ${businessId} AND q.status IN ('accepted', 'converted', 'archived')
    ORDER BY q.id, e.created_at DESC
  `) : null;
  const byQuote = new Map(links?.rows.map(row => [row.quote_id, row]));
  res.json({ data: rows.map(quote => ({
    ...quote, jobId: byQuote.get(quote.id)?.order_id ?? null, invoiceId: byQuote.get(quote.id)?.invoice_id ?? null,
  })) });
});

router.get("/quotes/requests", requireAuth, async (req, res) => {
  const businessId = (req as any).businessId as string;
  const requests = await db.select().from(quoteRequestsTable).where(eq(quoteRequestsTable.businessId, businessId)).orderBy(desc(quoteRequestsTable.createdAt));
  res.json({ data: requests.map(request => {
    if (request.source !== "website" && request.source !== "email") return request;
    const details = request.extractedData as Parameters<typeof extractEnquiryDetails>[1] | null;
    const body = request.originalBody ?? "";
    const extracted = extractEnquiryDetails(body, details ?? {}, request.subject);
    const populated = Object.fromEntries(Object.entries(extracted).filter(([, value]) => value !== undefined && value !== ""));
    if (!extracted.name && request.inboundMessageId && body) delete details?.name;
    if (!extracted.email && request.inboundMessageId && body) delete details?.email;
    return { ...request, source: request.source === "website" ? "website" : enquiryEmailSource(request.subject, body), extractedData: { ...details, ...populated } };
  }) });
});

// Tenant-scoped customer identification for an RFQ. Matching is advisory only;
// linking or creating a customer remains an explicit, permissioned action.
router.get("/quotes/requests/:id/customer-matches", requireAuth, async (req, res) => {
  const businessId = (req as any).businessId as string;
  const request = await db.query.quoteRequestsTable.findFirst({ where: and(eq(quoteRequestsTable.id, String(req.params.id)), eq(quoteRequestsTable.businessId, businessId)) });
  if (!request) { res.status(404).json({ error: "RFQ not found" }); return; }
  const incoming: any = request.extractedData ?? {};
  const customers = await db.select().from(customersTable).where(eq(customersTable.businessId, businessId));
  const matches = customers.map(customer => {
    const sender = typeof incoming.email === "string" ? incoming.email.trim().toLowerCase() : "";
    const phone = (value: unknown) => String(value ?? "").replace(/\D/g, "").replace(/^(?:0027|27)(?=\d{9}$)/, "0");
    const incomingPhone = phone(incoming.phone);
    const scores = {
      name: similarity(incoming.name, customer.fullName),
      company: similarity(incoming.companyName, customer.companyName),
      email: sender && sender === customer.email.trim().toLowerCase() ? 1 : 0,
      phone: incomingPhone.length >= 7 && incomingPhone === phone(customer.phone) ? 1 : 0,
      address: similarity(incoming.address, customer.address),
    };
    const score = Math.max(scores.name, scores.email, scores.phone, scores.address);
    return { customer, score, matchedFields: Object.entries(scores).filter(([, value]) => value >= .75).map(([key]) => key), conflicts: Object.entries({ email: [incoming.email, customer.email], phone: [incoming.phone, customer.phone] }).filter(([, values]) => values[0] && values[1] && normalize(values[0]) !== normalize(values[1])).map(([key]) => key) };
  }).filter(match => match.score >= .55).sort((a, b) => b.score - a.score).slice(0, 5);
  res.json({ incoming, matches, attachments: (request.attachments ?? []).map(({ name }) => ({ name })), originalBody: request.originalBody, requiresReview: matches.length > 0 });
});

router.post("/quotes/requests", requireAuth, requireMinimumRole("staff"), async (req, res) => {
  const parsed = CreateRequest.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid quotation request", details: parsed.error.issues }); return; }
  const businessId = (req as any).businessId as string;
  if (parsed.data.customerId) {
    const customer = await db.query.customersTable.findFirst({ where: and(eq(customersTable.id, parsed.data.customerId), eq(customersTable.businessId, businessId)) });
    if (!customer) { res.status(404).json({ error: "Customer not found" }); return; }
  }
  const row = { id: generateId(), businessId, customerId: parsed.data.customerId ?? null, source: parsed.data.source, subject: parsed.data.subject ?? null, originalBody: parsed.data.originalBody ?? null, extractedData: parsed.data.extractedData, missingInformation: parsed.data.missingInformation, status: "request" as const };
  const [created] = await db.insert(quoteRequestsTable).values(row).returning();
  res.status(201).json(created);
});

router.post("/quotes/requests/:id/customer", requireAuth, requireMinimumRole("admin"), async (req, res) => {
  const parsed = z.object({customerId:z.string().min(1),confirmed:z.literal(true)}).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({error:"Select a customer and explicitly confirm the link"});return; }
  const businessId = (req as any).businessId as string;
  const result = await db.transaction(async tx => {
    const [rfq] = await tx.select().from(quoteRequestsTable).where(and(eq(quoteRequestsTable.id,String(req.params.id)),eq(quoteRequestsTable.businessId,businessId))).for("update");
    if (!rfq) return {status:404,error:"RFQ not found"};
    const customer = await tx.query.customersTable.findFirst({where:and(eq(customersTable.id,parsed.data.customerId),eq(customersTable.businessId,businessId))});
    if (!customer) return {status:404,error:"Customer not found"};
    if (rfq.customerId === customer.id) return {status:200,customerId:customer.id};
    const quotations = await tx.select().from(quotesTable).where(and(eq(quotesTable.requestId,rfq.id),eq(quotesTable.businessId,businessId))).for("update");
    if (quotations.length) return {status:409,error:"This RFQ already has quotations. Customer reassignment requires a reviewed quotation revision."};
    await tx.update(quoteRequestsTable).set({customerId:customer.id}).where(and(eq(quoteRequestsTable.id,rfq.id),eq(quoteRequestsTable.businessId,businessId)));
    await tx.insert(auditLogsTable).values({id:generateId(),businessId,userId:(req as any).userId,action:"LINK_RFQ_CUSTOMER",entityType:"quote_request",entityId:rfq.id,metadata:{previousCustomerId:rfq.customerId,customerId:customer.id,confirmed:true}});
    return {status:200,customerId:customer.id};
  });
  res.status(result.status).json(result);
});

router.post("/quotes", requireAuth, requireMinimumRole("admin"), async (req, res) => {
  const parsed = CreateQuote.extend({requestId:z.string().optional()}).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid quotation", details: parsed.error.issues }); return; }
  const businessId = (req as any).businessId as string, userId = (req as any).userId as string;
  const customer = parsed.data.customerId ? await db.query.customersTable.findFirst({ where: and(eq(customersTable.id, parsed.data.customerId), eq(customersTable.businessId, businessId)) }) : null;
  if (parsed.data.customerId && !customer) { res.status(404).json({ error: "Customer not found" }); return; }
  const request = parsed.data.requestId ? await db.query.quoteRequestsTable.findFirst({ where: and(eq(quoteRequestsTable.id, parsed.data.requestId), eq(quoteRequestsTable.businessId, businessId)) }) : undefined;
  if (request?.status === "archived") { res.status(409).json({ error: "This enquiry is archived." }); return; }
  if (parsed.data.requestId && !request) { res.status(404).json({ error: "Quotation request not found" }); return; }
  if (request?.customerId && parsed.data.customerId && request.customerId !== parsed.data.customerId) {
    res.status(409).json({ error: "This enquiry is linked to another client." }); return;
  }
  const reference = `Q-${new Date().getUTCFullYear()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const subtotal = parsed.data.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const [quote] = await db.transaction(async (tx) => {
    const requestId = request?.id ?? generateId();
    if (!request) await tx.insert(quoteRequestsTable).values({id:requestId,businessId,customerId:parsed.data.customerId,source:"manual",subject:parsed.data.shipmentDetails.cargoType || "Freight enquiry",extractedData:parsed.data.shipmentDetails});
    const [q] = await tx.insert(quotesTable).values({ id: generateId(), businessId, requestId, customerId: parsed.data.customerId ?? request?.customerId ?? null, reference, currency: parsed.data.currency.toUpperCase(), subtotal: subtotal.toFixed(2), total: subtotal.toFixed(2), estimatedCost: parsed.data.estimatedCost.toFixed(2), validUntil: parsed.data.validUntil ?? null, terms: parsed.data.terms ?? null, createdBy: userId }).returning();
    await tx.insert(quoteLineItemsTable).values(parsed.data.items.map((item) => ({ id: generateId(), quoteId: q.id, description: item.description, quantity: item.quantity.toFixed(3), unitPrice: item.unitPrice.toFixed(2), amount: (item.quantity * item.unitPrice).toFixed(2), category: item.category })));
    await tx.insert(quoteRevisionsTable).values({ id: generateId(), quoteId: q.id, version: "1", snapshot: parsed.data, createdBy: userId });
    await tx.insert(quoteEventsTable).values({ id: generateId(), quoteId: q.id, businessId, type: "created", actorId: userId });
    return [q];
  });
  res.status(201).json(quote);
});

router.put("/quotes/:id", requireAuth, requireMinimumRole("admin"), async (req, res) => {
  const parsed = CreateQuote.extend({ version: z.string().regex(/^\d+$/) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid quotation", details: parsed.error.issues }); return; }
  const businessId = (req as any).businessId as string;
  const userId = (req as any).userId as string;
  const result = await db.transaction(async tx => {
    const [existing] = await tx.select().from(quotesTable).where(and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.businessId, businessId))).for("update");
    if (!existing) return { status: 404, error: "Quotation not found" };
    if (!["draft", "changes_requested"].includes(existing.status)) return { status: 409, error: "Only drafts and revision requests can be edited" };
    if (existing.version !== parsed.data.version) return { status: 409, error: "Quotation changed. Reload before saving." };
    if (existing.customerId !== (parsed.data.customerId ?? null) || existing.requestId !== parsed.data.requestId) return { status: 409, error: "Customer and RFQ reassignment requires a separate review" };
    const version = String(Number(existing.version) + 1);
    const subtotal = parsed.data.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0).toFixed(2);
    const [quote] = await tx.update(quotesTable).set({ version, subtotal, total: (Number(subtotal) + Number(existing.tax)).toFixed(2), terms: parsed.data.terms ?? null, validUntil: parsed.data.validUntil ?? existing.validUntil, estimatedCost: parsed.data.estimatedCost.toFixed(2), currency: parsed.data.currency, acceptanceTokenHash: null, acceptanceTokenExpiresAt: null, updatedAt: new Date() }).where(and(eq(quotesTable.id, existing.id), eq(quotesTable.businessId, businessId))).returning();
    await tx.delete(quoteLineItemsTable).where(eq(quoteLineItemsTable.quoteId, existing.id));
    await tx.insert(quoteLineItemsTable).values(parsed.data.items.map(item => ({ id: generateId(), quoteId: existing.id, description: item.description, quantity: item.quantity.toFixed(3), unitPrice: item.unitPrice.toFixed(2), amount: (item.quantity * item.unitPrice).toFixed(2), category: item.category })));
    await tx.insert(quoteRevisionsTable).values({ id: generateId(), quoteId: existing.id, version, snapshot: parsed.data, createdBy: userId });
    await tx.insert(quoteEventsTable).values({ id: generateId(), quoteId: existing.id, businessId, type: "revised", actorId: userId, metadata: { version } });
    return { status: 200, quote };
  });
  res.status(result.status).json("quote" in result ? result.quote : { error: result.error });
});

router.get("/quotes/:id", requireAuth, async (req, res) => {
  const businessId = (req as any).businessId as string;
  const quote = await db.query.quotesTable.findFirst({ where: and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.businessId, businessId)) });
  if (!quote) { res.status(404).json({ error: "Quotation not found" }); return; }
  const [items, revisions] = await Promise.all([
    db.select().from(quoteLineItemsTable).where(eq(quoteLineItemsTable.quoteId, quote.id)),
    db.select().from(quoteRevisionsTable).where(eq(quoteRevisionsTable.quoteId, quote.id)).orderBy(desc(quoteRevisionsTable.createdAt)),
  ]);
  const { acceptanceTokenHash, ...data } = quote;
  const latestRevision = revisions.find(revision => revision.version === quote.version);
  const snapshot = latestRevision?.snapshot as { shipmentDetails?: Record<string, string> } | undefined;
  res.json({ ...data, items, revisions, shipmentDetails: snapshot?.shipmentDetails ?? {} });
});

router.post("/quotes/requests/:id/archive", requireAuth, requireMinimumRole("admin"), async (req, res) => {
  const { businessId, userId } = req as any;
  const id = String(req.params.id);
  const archived = await db.transaction(async tx => {
    const scope = and(eq(quoteRequestsTable.id, id), eq(quoteRequestsTable.businessId, businessId));
    const [rfq] = await tx.select().from(quoteRequestsTable).where(scope).for("update");
    if (!rfq) return false;
    if (rfq.status === "archived") return true;
    await tx.update(quoteRequestsTable).set({ status: "archived" }).where(scope);
    await tx.insert(auditLogsTable).values({ id: generateId(), businessId, userId, action: "ARCHIVE_RFQ", entityType: "quote_request", entityId: id });
    return true;
  });
  res.status(archived ? 200 : 404).json(archived ? { archived } : { error: "Enquiry not found" });
});

router.post("/quotes/:id/archive", requireAuth, requireMinimumRole("admin"), async (req, res) => {
  const businessId = (req as any).businessId as string;
  const result = await db.transaction(async tx => {
    const [quote] = await tx.select().from(quotesTable).where(and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.businessId, businessId))).for("update");
    if (!quote) return { status: 404, error: "Quotation not found" };
    if (quote.status === "archived") return { status: 200, archived: true };
    if (!["draft", "sent", "rejected", "expired", "changes_requested", "accepted", "converted"].includes(quote.status)) return { status: 409, error: "This quotation cannot be archived." };
    await tx.update(quotesTable).set({status:"archived",acceptanceTokenHash:null,acceptanceTokenExpiresAt:null,updatedAt:new Date()}).where(eq(quotesTable.id,quote.id));
    await tx.insert(quoteEventsTable).values({id:generateId(),businessId,quoteId:quote.id,type:"archived",actorId:(req as any).userId,metadata:{previousStatus:quote.status}});
    return { status: 200, archived: true };
  });
  res.status(result.status).json(result);
});

router.post("/quotes/:id/send", requireAuth, requireMinimumRole("admin"), async (req, res) => {
  const businessId = (req as any).businessId as string;
  const result = await db.transaction(async tx => {
    const [quote] = await tx.select().from(quotesTable)
      .where(and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.businessId, businessId))).for("update");
    if (!quote) return { status: 404, error: "Quotation not found" };
    if (quote.status === "sent") return { status: 200, validUntil: quote.validUntil };
    if (!["draft", "changes_requested"].includes(quote.status)) return { status: 409, error: "This quotation cannot be sent" };
    let customer = quote.customerId ? await tx.query.customersTable.findFirst({ where: and(eq(customersTable.id, quote.customerId), eq(customersTable.businessId, businessId)) }) : undefined;
    const business = await tx.query.businessesTable.findFirst({ where: eq(businessesTable.id, businessId) });
    if (!business) return { status: 422, error: "A client email and workspace are required" };
    const revision = await tx.query.quoteRevisionsTable.findFirst({ where: and(eq(quoteRevisionsTable.quoteId, quote.id), eq(quoteRevisionsTable.version, quote.version)), orderBy: desc(quoteRevisionsTable.createdAt) });
    const contact = quotationDetails(revision?.snapshot);
    const recipient = z.string().trim().email().safeParse(contact.email?.trim() || customer?.email);

    if (!recipient.success) return { status: 422, error: "Enter a valid quotation recipient email." };
    if (!customer) {
      const contactName = contact.name?.trim() || contact.companyName?.trim();
      if (!contactName) return { status: 422, error: "Enter the recipient’s name or company." };
      const candidates = (await tx.select().from(customersTable).where(eq(customersTable.businessId, businessId))).filter(client =>
        client.email.trim().toLowerCase() === recipient.data.toLowerCase()
        || similarity(contactName, client.fullName) >= 0.75
        || similarity(contact.companyName, client.companyName) >= 0.75);
      const exact = candidates.filter(client => client.email.trim().toLowerCase() === recipient.data.toLowerCase()
        && (normalize(contactName) === normalize(client.fullName) || normalize(contactName) === normalize(client.companyName))
        && (!contact.phone || !client.phone || normalize(contact.phone) === normalize(client.phone))
        && (!contact.companyName || !client.companyName || normalize(contact.companyName) === normalize(client.companyName)));
      const choice = req.body?.clientChoice;
      if (candidates.length && exact.length !== 1 && choice == null) {
        return { status: 200, review: candidates.map(({ id, fullName, companyName, email }) => ({ id, fullName, companyName, email })) };
      }
      customer = choice === "new" ? undefined : choice == null ? exact[0] : candidates.find(candidate => candidate.id === choice);
      if (choice != null && choice !== "new" && !customer) return { status: 409, error: "Client matches changed. Review them again." };
    }
    const items = await tx.select().from(quoteLineItemsTable).where(eq(quoteLineItemsTable.quoteId, quote.id));
    if (!items.length || Number(quote.total) <= 0) return { status: 422, error: "Add priced charges before sending" };
    const token = crypto.randomBytes(32).toString("base64url");
    const origin = new URL(process.env.PUBLIC_APP_URL || "https://freightics.olyxee.com").origin;
    const link = `${origin}/quotation/${quote.id}/${token}`;
    const expiresAt = quote.validUntil ?? new Date(Date.now() + await quotationValidityDays(businessId) * 86_400_000);
    if (expiresAt <= new Date()) return { status: 422, error: "Update the quotation validity before sending" };
    const subject = `Your freight quotation · ${quote.reference}`;
    const name = (contact.name || customer?.fullName || contact.companyName || "").trim().split(/\s+/)[0] || "there";
    const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const intro = "Thanks for getting in touch. We’ve put together a quotation for your shipment.";
    const reply = "Have a question or need anything changed? Just reply to this email.";
    const text = [`Hi ${name},`, intro, `Quotation: ${link}`, reply, `Thanks,\nThe ${business.name} team`].join("\n\n");
    const html = `<p>Hi ${escapeHtml(name)},</p><p>${intro}</p><p><a href="${escapeHtml(link)}">Quotation</a></p><p>${reply}</p><p>Thanks,<br>The ${escapeHtml(business.name)} team</p>`;
    const delivery = await sendQuotationEmail({ businessId, businessName: business.name,
      replyToEmail: business.supportEmail, recipient: recipient.data, subject, text, html });
    if (delivery.configurationMissing) return { status: 503, error: "Quotation delivery is unavailable because outbound email is not configured. Your quotation is saved and can be sent once email is set up." };
    if (!delivery.success) return { status: 502, error: "The email provider could not deliver this quotation. Your quotation is saved. Verify the client email address and try again." };
    await tx.update(quotesTable).set({ status: "sent", customerId: customer?.id ?? null, updatedAt: new Date(),
      acceptanceTokenHash: crypto.createHash("sha256").update(token).digest("hex"),
      validUntil: expiresAt, acceptanceTokenExpiresAt: expiresAt }).where(eq(quotesTable.id, quote.id));
    await tx.insert(quoteEventsTable).values({ id: generateId(), quoteId: quote.id, businessId, type: "sent", actorId: (req as any).userId, metadata: { messageId: delivery.messageId, customerId: customer?.id ?? null } });
    return { status: 200, validUntil: expiresAt };
  });
  res.status(result.status).json("error" in result ? { error: result.error } : "review" in result ? { review: result.review } : { status: "sent", validUntil: result.validUntil });
});

router.get("/public/quotes/:id/:token", async (req, res) => {
  const hash = crypto.createHash("sha256").update(String(req.params.token)).digest("hex");
  const quote = await db.query.quotesTable.findFirst({ where: and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.acceptanceTokenHash, hash)) });
  if (!quote || !quote.acceptanceTokenExpiresAt || quote.acceptanceTokenExpiresAt < new Date()) { res.status(404).json({ error: "Quote link expired or invalid" }); return; }
  const items = await db.select({ description: quoteLineItemsTable.description, quantity: quoteLineItemsTable.quantity, unitPrice: quoteLineItemsTable.unitPrice, amount: quoteLineItemsTable.amount }).from(quoteLineItemsTable).where(eq(quoteLineItemsTable.quoteId, quote.id));
  const [revision, business, customer] = await Promise.all([
    db.query.quoteRevisionsTable.findFirst({ where: and(eq(quoteRevisionsTable.quoteId, quote.id), eq(quoteRevisionsTable.version, quote.version)), orderBy: desc(quoteRevisionsTable.createdAt) }),
    db.query.businessesTable.findFirst({ where: eq(businessesTable.id, quote.businessId) }),
    quote.customerId ? db.query.customersTable.findFirst({ where: and(eq(customersTable.id, quote.customerId), eq(customersTable.businessId, quote.businessId)) }) : undefined,
  ]);
  const details = quotationDetails(revision?.snapshot);
  res.set("Cache-Control", "no-store").json({
    id: quote.id, reference: quote.reference, status: quote.status, total: quote.total, currency: quote.currency,
    validUntil: quote.validUntil, terms: quote.terms, items,
    details: { ...details, companyName: details.companyName || customer?.companyName || customer?.fullName, email: details.email || customer?.email },
    business: business && { name: business.name, logo: business.businessLogoUrl, location: business.location, phone: business.phone, email: business.supportEmail },
  });
});

router.post("/public/quotes/:id/:token/decision", async (req, res) => {
  const decision = z.enum(["accepted", "changes_requested", "rejected"]).safeParse(req.body?.decision);
  if (!decision.success) { res.status(400).json({ error: "Decision must be accepted, changes_requested, or rejected" }); return; }
  const hash = crypto.createHash("sha256").update(String(req.params.token)).digest("hex");
  const result = await db.transaction(async tx => {
    const [updated] = await tx.update(quotesTable).set({ status: decision.data, acceptedAt: decision.data === "accepted" ? new Date() : null, updatedAt: new Date() }).where(and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.acceptanceTokenHash, hash), eq(quotesTable.status, "sent"), gt(quotesTable.acceptanceTokenExpiresAt, new Date()))).returning();
    if (updated) await tx.insert(quoteEventsTable).values({ id: generateId(), quoteId: updated.id, businessId: updated.businessId, type: decision.data, metadata: { message: typeof req.body?.message === "string" ? req.body.message.slice(0, 10000) : null } });
    if (!updated) {
      const previous = await tx.query.quotesTable.findFirst({
        where: and(eq(quotesTable.id, String(req.params.id)), eq(quotesTable.acceptanceTokenHash, hash),
          eq(quotesTable.status, decision.data), gt(quotesTable.acceptanceTokenExpiresAt, new Date())),
      });
      return previous ? { quote: previous } : null;
    }
    if (decision.data !== "accepted") return { quote: updated };
    const businessId = updated.businessId;
    const [linkedClient, business, revision, owners, timing] = await Promise.all([
      updated.customerId ? tx.query.customersTable.findFirst({ where: and(eq(customersTable.id, updated.customerId), eq(customersTable.businessId, businessId)) }) : undefined,
      tx.query.businessesTable.findFirst({ where: eq(businessesTable.id, businessId) }),
      tx.query.quoteRevisionsTable.findFirst({ where: and(eq(quoteRevisionsTable.quoteId, updated.id), eq(quoteRevisionsTable.version, updated.version)), orderBy: desc(quoteRevisionsTable.createdAt) }),
      tx.select({ email: usersTable.email }).from(usersTable).where(and(eq(usersTable.businessId, businessId), eq(usersTable.role, "owner"))),
      quotationInvoiceTiming(businessId),
    ]);
    if (!business || (updated.customerId && !linkedClient)) throw new Error("Quotation workspace or client is unavailable");
    const fields = quotationDetails(revision?.snapshot);
    let customer = linkedClient;
    if (!customer) {
      const email = z.string().trim().email().parse(fields.email).toLowerCase();
      const fullName = fields.name?.trim() || fields.companyName?.trim();
      if (!fullName) throw new Error("Quotation recipient name is missing");
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${businessId + ":" + email}))`);
      const existing = await tx.select().from(customersTable).where(and(eq(customersTable.businessId, businessId), sql`lower(trim(${customersTable.email})) = ${email}`));
      const same = existing.filter(client => normalize(client.fullName) === normalize(fullName)
        && (!fields.phone || !client.phone || normalize(fields.phone) === normalize(client.phone))
        && (!fields.companyName || !client.companyName || normalize(fields.companyName) === normalize(client.companyName)));
      const [created] = same.length === 1 ? same : await tx.insert(customersTable).values({
        id: generateId(), businessId, email, fullName, companyName: fields.companyName?.trim() || null,
        phone: fields.phone?.trim() || null, address: fields.address?.trim() || null,
      }).returning();
      customer = created;
      await tx.update(quotesTable).set({ customerId: customer.id })
        .where(and(eq(quotesTable.id, updated.id), eq(quotesTable.businessId, businessId)));
      if (same.length !== 1) await tx.insert(auditLogsTable).values({ id: generateId(), businessId, action: "CREATE_CUSTOMER", entityType: "customer", entityId: customer.id, metadata: { quotationId: updated.id } });
    }
    const orderId = generateId();
    const invoiceId = generateId();
    const invoiceNumber = `INV-${invoiceId.slice(0, 14).toUpperCase()}`;
    const trackingId = generateTrackingId(resolveTrackingPrefix(business.trackingIdPrefix, business.name));
    const now = new Date();
    const deferred = timing === "arrival";
    const dueDate = deferred ? null : invoiceDueDate(business.invoicePaymentTerms, now);
    await tx.insert(ordersTable).values({
      id: orderId, businessId, customerId: customer.id, trackingId, orderReference: updated.reference,
      jobNumber: `JOB-${orderId.slice(0, 14).toUpperCase()}`, origin: fields.origin, destination: fields.destination, cargoType: fields.cargoType,
      weight: fields.weight, dimensions: fields.dimensions, serviceRequired: fields.serviceRequired,
      transportMode: fields.transportMode, currentStatus: "ORDER_CONFIRMED", billingType: deferred ? "POSTPAID" : "PREPAID",
    });
    await tx.insert(trackingEventsTable).values({ id: generateId(), orderId, status: "ORDER_CONFIRMED", message: "Quotation accepted" });
    await tx.insert(invoicesTable).values({
      id: invoiceId, businessId, customerId: customer.id, orderId, invoiceNumber, subtotal: updated.subtotal,
      total: updated.total, currency: updated.currency, status: "draft", dueDate,
    });
    if (deferred) await tx.execute(sql`INSERT INTO arrival_invoice_jobs (invoice_id, recipient)
      VALUES (${invoiceId}, ${fields.email?.trim() || customer.email})`);
    await tx.update(ordersTable).set({ invoiceId, billingStatus: "INVOICED", updatedAt: now })
      .where(and(eq(ordersTable.id, orderId), eq(ordersTable.businessId, businessId)));
    await tx.insert(quoteEventsTable).values({
      id: generateId(), quoteId: updated.id, businessId, type: "invoice_created", metadata: { invoiceId, orderId },
    });
    return { quote: updated, workflow: { invoiceId, invoiceNumber, orderId, trackingId, now, fields, business, customer, owners, deferred, dueDate } };
  });
  if (!result) { res.status(409).json({ error: "Quote is no longer available for a decision" }); return; }
  if (result.workflow) {
    const { invoiceId, invoiceNumber, orderId, trackingId, now, fields, business, customer, owners, deferred, dueDate } = result.workflow;
    const { quote } = result;
    try {
      const billingReady = Boolean((business.invoiceLegalName || business.name).trim() && (business.invoiceAddress || business.location)?.trim());
      const delivery = !deferred && billingReady ? await sendInvoiceEmail({
        businessId: business.id, senderBusinessName: business.name, customerEmail: fields.email?.trim() || customer.email,
        customerName: customer.fullName, customerAddress: customer.address, customerPhone: customer.phone,
        invoiceNumber, createdAt: now, dueDate: dueDate ?? now, description: fields.cargoType || `Freight services · ${quote.reference}`,
        serviceDetails: "", quantity: 1, subtotal: Number(quote.subtotal), additionalCharges: Number(quote.total) - Number(quote.subtotal),
        total: Number(quote.total), currency: quote.currency, businessName: business.invoiceLegalName || business.name,
        supportEmail: business.invoiceEmail || business.supportEmail || "", businessPhone: business.invoicePhone || business.phone,
        businessAddress: business.invoiceAddress || business.location, logoUrl: business.businessLogoUrl || business.invoiceLogoUrl,
        companyRegistration: business.invoiceRegistrationNumber || undefined, taxNumber: business.invoiceTaxNumber,
        paymentDetails: business.invoicePaymentDetails, paymentTerms: business.invoicePaymentTerms,
        footerNote: business.invoiceFooterNote, trackingId, orderReference: quote.reference,
        origin: fields.origin, destination: fields.destination, transportMode: fields.transportMode,
      }) : { success: false };
      if (delivery.success) {
        const sentAt = new Date();
        await db.transaction(async tx => {
          await tx.update(invoicesTable).set({ status: "sent", sentAt, updatedAt: sentAt }).where(and(eq(invoicesTable.id, invoiceId), eq(invoicesTable.businessId, business.id), eq(invoicesTable.status, "draft")));
          await tx.update(ordersTable).set({ billingStatus: "AWAITING_PAYMENT", updatedAt: sentAt }).where(and(eq(ordersTable.id, orderId), eq(ordersTable.businessId, business.id), eq(ordersTable.billingStatus, "INVOICED")));
        });
      }
      const invoiceMessage = deferred ? "Freightics will email the invoice when the shipment reaches its destination."
        : delivery.success ? "We’ve emailed the PDF invoice to the client." : "The invoice remains a draft. You can check the billing details and send it from Finance.";
      const message = [`Hi ${business.name} team,`, `${customer.fullName} has accepted quotation ${quote.reference}. Job ${trackingId} is ready for your team, and invoice ${invoiceNumber} has been created.`, invoiceMessage, "When you have a moment, open the job and fill in any shipment details that are still missing.", "Thanks,\nFreightics"].join("\n\n");
      await Promise.all(owners.map(owner => sendQuotationEmail({
        businessId: business.id, businessName: business.name, recipient: owner.email,
        subject: `Quotation accepted · ${quote.reference}`, text: message,
        html: message.split("\n\n").map(paragraph => `<p>${paragraph.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`).join(""),
      })));
    } catch (err) {
      req.log.error({ err, invoiceId }, "Accepted quotation follow-up failed");
    }
  }
  res.json({ status: result.quote.status });
});

export default router;

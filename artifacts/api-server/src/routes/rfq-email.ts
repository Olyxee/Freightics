import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { auditLogsTable, db, inboundEmailMessagesTable, quoteRequestsTable, workspaceEmailConnectionsTable } from "@workspace/db";
import { requireAuth } from "../lib/auth";
import { newRfqInbox } from "../lib/rfq-email";

const router = Router();
const email = z.string().email().max(254).transform(value => value.toLowerCase());
const message = z.object({
  messageId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
  recipient: email,
  sender: email,
  subject: z.string().max(300),
  body: z.string().max(100_000),
});

router.get("/quotes/inbox", requireAuth, async (req, res) => {
  const businessId: string = (req as any).businessId;
  let existing = await db.query.workspaceEmailConnectionsTable.findFirst({
    where: eq(workspaceEmailConnectionsTable.businessId, businessId),
  });
  if (!existing && ["owner", "admin"].includes((req as any).role)) {
    await db.insert(workspaceEmailConnectionsTable).values(newRfqInbox(businessId)).onConflictDoNothing();
    existing = await db.query.workspaceEmailConnectionsTable.findFirst({
      where: eq(workspaceEmailConnectionsTable.businessId, businessId),
    });
  }
  res.json({ address: existing?.inboundAddress ?? null });
});

router.post("/quotes/inbox", requireAuth, async (req, res) => {
  if (!["owner", "admin"].includes((req as any).role)) {
    res.status(403).end();
    return;
  }
  const businessId: string = (req as any).businessId;
  await db.insert(workspaceEmailConnectionsTable).values(newRfqInbox(businessId)).onConflictDoNothing();
  const inbox = await db.query.workspaceEmailConnectionsTable.findFirst({
    where: eq(workspaceEmailConnectionsTable.businessId, businessId),
  });
  res.json({ address: inbox?.inboundAddress ?? null });
});

router.post("/internal/rfq-email", async (req, res) => {
  const secret = process.env.RFQ_INGEST_SECRET;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (!secret || secret.length < 32 || !timingSafeEqual(digest(req.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    res.status(401).end();
    return;
  }
  const parsed = message.safeParse(req.body);
  if (!parsed.success) { res.status(400).end(); return; }
  const { messageId, recipient, sender, subject, body } = parsed.data;
  await db.transaction(async tx => {
    const inbox = await tx.query.workspaceEmailConnectionsTable.findFirst({
      where: eq(workspaceEmailConnectionsTable.inboundAddress, recipient),
    });
    if (!inbox) return;
    const businessId = inbox.businessId;
    const id = randomUUID();
    const inserted = await tx.insert(inboundEmailMessagesTable).values({
      id, businessId, providerMessageId: `ses:${messageId}:${recipient}`,
      fromAddress: sender, toAddress: recipient, subject, bodyText: body,
    }).onConflictDoNothing().returning({ id: inboundEmailMessagesTable.id });
    if (!inserted.length) return;
    const rfqId = randomUUID();
    await tx.insert(quoteRequestsTable).values({
      id: rfqId, businessId, source: "email", inboundMessageId: id, subject,
      originalBody: body, extractedData: { email: sender },
    });
    await tx.insert(auditLogsTable).values({
      id: randomUUID(), businessId, action: "RECEIVE_RFQ_EMAIL", entityType: "quote_request", entityId: rfqId,
    });
  });
  res.status(204).end();
});

export default router;

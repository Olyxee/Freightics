import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { S3Client, GetObjectCommand, GetObjectTaggingCommand } from "@aws-sdk/client-s3";
import { z } from "zod";
import { auditLogsTable, db, inboundEmailMessagesTable, quoteRequestsTable, workspaceEmailConnectionsTable } from "@workspace/db";
import { requireAuth, requireMinimumRole } from "../lib/auth";
import { enquiryEmailSource, extractEnquiryDetails } from "../lib/rfq-extraction";
import { newRfqInbox } from "../lib/rfq-email";
import { documentExpiry, documentRetentionDays } from "../lib/document-retention";

const router = Router();
const email = z.string().email().max(254).transform(value => value.toLowerCase());
const message = z.object({
  messageId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
  recipient: email,
  sender: email,
  subject: z.string().max(300),
  body: z.string().max(100_000),
  contact: z.object({ forwarded: z.boolean().optional(), email: email.optional().catch(undefined),
    replyToEmail: email.optional().catch(undefined), replyToName: z.string().max(300).optional().catch(undefined),
    name: z.string().max(300).optional().catch(undefined), phone: z.string().max(200).optional(),
    companyName: z.string().max(200).optional() }).default({}),
  attachments: z.array(z.object({
    name: z.string().regex(/^[a-zA-Z0-9._ -]{1,120}$/),
    contentType: z.enum(["application/pdf", "image/png", "image/jpeg"]),
    storageKey: z.string().regex(/^attachments\/[a-zA-Z0-9_-]{1,200}\/\d+$/),
  })).max(10).default([]),
});

router.get("/quotes/requests/:id/attachments/:index", requireAuth, async (req, res) => {
  const businessId: string = (req as any).businessId;
  const rfq = await db.query.quoteRequestsTable.findFirst({
    where: and(eq(quoteRequestsTable.id, String(req.params.id)), eq(quoteRequestsTable.businessId, businessId)),
  });
  const index = String(req.params.index);
  const file = /^\d+$/.test(index) ? rfq?.attachments?.[Number(index)] : undefined;
  if (!file?.storageKey || !file.storageKey.startsWith("attachments/")) { res.status(404).end(); return; }
  if (!rfq || documentExpiry(rfq.createdAt, await documentRetentionDays(businessId)).getTime() <= Date.now()) {
    res.status(410).json({ error: "Attachment retention period has ended" }); return;
  }
  const Bucket = process.env.RFQ_MAIL_BUCKET;
  if (!Bucket) { res.status(503).json({ error: "Attachment storage unavailable" }); return; }
  const client = new S3Client({ region: "af-south-1" });
  try {
    const object = { Bucket, Key: file.storageKey };
    const tags = await client.send(new GetObjectTaggingCommand(object));
    if (!tags.TagSet?.some(tag => tag.Key === "GuardDutyMalwareScanStatus" && tag.Value === "NO_THREATS_FOUND")) {
      res.status(423).json({ error: "Attachment is awaiting clearance or was blocked by malware screening" });
      return;
    }
    const content = await client.send(new GetObjectCommand({ ...object, VersionId: tags.VersionId }));
    if (!content.Body || !content.ContentLength || content.ContentLength > 5 * 1024 * 1024) {
      res.status(404).end(); return;
    }
    res.set("Cache-Control", "private, no-store").set("X-Content-Type-Options", "nosniff");
    res.attachment(file.name).type("application/octet-stream").send(Buffer.from(await content.Body.transformToByteArray()));
  } catch {
    res.status(503).json({ error: "Attachment is unavailable or has expired" });
  } finally {
    client.destroy();
  }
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
  res.set("Cache-Control", "private, no-store").json({ address: existing?.inboundAddress ?? null, verified: Boolean(existing?.verifiedAt), preference: existing?.status ?? null });
});

router.post("/quotes/inbox/setup", requireAuth, requireMinimumRole("owner"), async (req, res) => {
  const action = z.enum(["test", "dismissed", "manual", "website"]).safeParse(req.body?.action);
  if (!action.success) { res.status(400).json({ error: "Choose a website setup option." }); return; }
  const businessId = (req as any).businessId as string;
  await db.insert(workspaceEmailConnectionsTable).values(newRfqInbox(businessId)).onConflictDoNothing();
  const code = action.data === "test" ? `FREIGHTICS-${randomUUID()}` : null;
  await db.update(workspaceEmailConnectionsTable).set(code
    ? { verificationTokenHash: createHash("sha256").update(code).digest("hex") }
    : { status: action.data }).where(and(eq(workspaceEmailConnectionsTable.businessId, businessId), isNull(workspaceEmailConnectionsTable.verifiedAt)));
  res.set("Cache-Control", "private, no-store").json({ code });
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
  res.set("Cache-Control", "private, no-store").json({ address: inbox?.inboundAddress ?? null });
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
  const { messageId, recipient, sender, subject, body, contact, attachments } = parsed.data;
  if (attachments.some(file => !file.storageKey.startsWith(`attachments/${messageId}/`))) {
    res.status(400).end(); return;
  }
  await db.transaction(async tx => {
    const inbox = await tx.query.workspaceEmailConnectionsTable.findFirst({
      where: eq(workspaceEmailConnectionsTable.inboundAddress, recipient),
    });
    if (!inbox) return;
    const businessId = inbox.businessId;
    const id = randomUUID();
    const inserted = await tx.insert(inboundEmailMessagesTable).values({
      id, businessId, providerMessageId: `ses:${messageId}:${recipient}`,
      fromAddress: sender, toAddress: recipient, subject, bodyText: body, attachments,
    }).onConflictDoNothing().returning({ id: inboundEmailMessagesTable.id });
    if (!inserted.length) return;
    const rfqId = randomUUID();
    await tx.insert(quoteRequestsTable).values({
      id: rfqId, businessId, source: enquiryEmailSource(subject, body), inboundMessageId: id, subject,
      originalBody: body, attachments, extractedData: extractEnquiryDetails(body, contact, subject),
    });
    await tx.insert(auditLogsTable).values({
      id: randomUUID(), businessId, action: "RECEIVE_RFQ_EMAIL", entityType: "quote_request", entityId: rfqId,
    });
    for (const code of new Set(`${subject}\n${body}`.match(/\bFREIGHTICS-[0-9a-f-]{36}\b/g) ?? [])) {
      await tx.update(workspaceEmailConnectionsTable).set({ verifiedAt: new Date(), verificationTokenHash: null, status: "verified" })
        .where(and(eq(workspaceEmailConnectionsTable.id, inbox.id), eq(workspaceEmailConnectionsTable.businessId, businessId),
          isNull(workspaceEmailConnectionsTable.verifiedAt), eq(workspaceEmailConnectionsTable.verificationTokenHash, createHash("sha256").update(code).digest("hex"))));
    }
  });
  res.status(204).end();
});

export default router;

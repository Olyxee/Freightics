import { jsonb, numeric, pgTable, text, timestamp, index, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { businessesTable } from "./businesses";
import { customersTable } from "./customers";
import { ordersTable } from "./orders";
import { invoicesTable } from "./invoices";

export const QUOTE_STATUSES = ["request", "draft", "sent", "changes_requested", "accepted", "rejected", "expired", "converted", "archived"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const quoteRequestsTable = pgTable("quote_requests", {
  id: text("id").primaryKey(), businessId: text("business_id").notNull().references(() => businessesTable.id),
  customerId: text("customer_id").references(() => customersTable.id), source: text("source").notNull().default("manual"),
  inboundMessageId: text("inbound_message_id"), subject: text("subject"), originalBody: text("original_body"),
  attachments: jsonb("attachments").$type<Array<{ name: string; contentType?: string; storageKey?: string }>>(),
  extractedData: jsonb("extracted_data"), missingInformation: jsonb("missing_information").$type<string[]>(),
  status: text("status", { enum: QUOTE_STATUSES }).notNull().default("request"), createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ businessStatusIdx: index("quote_requests_business_status_idx").on(t.businessId, t.status) }));

export const quotesTable = pgTable("quotes", {
  id: text("id").primaryKey(), businessId: text("business_id").notNull().references(() => businessesTable.id),
  requestId: text("request_id").notNull().references(() => quoteRequestsTable.id), customerId: text("customer_id").notNull().references(() => customersTable.id),
  reference: text("reference").notNull(), version: numeric("version", { precision: 8, scale: 0 }).notNull().default("1"),
  status: text("status", { enum: QUOTE_STATUSES }).notNull().default("draft"), currency: text("currency").notNull().default("ZAR"),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull().default("0"), tax: numeric("tax", { precision: 14, scale: 2 }).notNull().default("0"),
  total: numeric("total", { precision: 14, scale: 2 }).notNull().default("0"), estimatedCost: numeric("estimated_cost", { precision: 14, scale: 2 }).notNull().default("0"),
  validUntil: timestamp("valid_until"), terms: text("terms"), acceptanceTokenHash: text("acceptance_token_hash"), acceptanceTokenExpiresAt: timestamp("acceptance_token_expires_at"),
  acceptedAt: timestamp("accepted_at"), convertedOrderId: text("converted_order_id").references(() => ordersTable.id), convertedInvoiceId: text("converted_invoice_id").references(() => invoicesTable.id),
  createdBy: text("created_by"), createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ businessReferenceUnique: unique("quotes_business_reference_version_unique").on(t.businessId, t.reference, t.version), businessStatusIdx: index("quotes_business_status_idx").on(t.businessId, t.status) }));

export const quoteLineItemsTable = pgTable("quote_line_items", { id: text("id").primaryKey(), quoteId: text("quote_id").notNull().references(() => quotesTable.id), description: text("description").notNull(), quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull().default("1"), unitPrice: numeric("unit_price", { precision: 14, scale: 2 }).notNull(), amount: numeric("amount", { precision: 14, scale: 2 }).notNull(), category: text("category").notNull().default("freight") });
export const quoteRevisionsTable = pgTable("quote_revisions", { id: text("id").primaryKey(), quoteId: text("quote_id").notNull().references(() => quotesTable.id), version: numeric("version", { precision: 8, scale: 0 }).notNull(), snapshot: jsonb("snapshot").notNull(), createdBy: text("created_by"), createdAt: timestamp("created_at").notNull().defaultNow() });
export const quoteEventsTable = pgTable("quote_events", { id: text("id").primaryKey(), quoteId: text("quote_id").notNull().references(() => quotesTable.id), businessId: text("business_id").notNull().references(() => businessesTable.id), type: text("type").notNull(), actorId: text("actor_id"), metadata: jsonb("metadata"), createdAt: timestamp("created_at").notNull().defaultNow() });
export const inboundEmailMessagesTable = pgTable("inbound_email_messages", { id: text("id").primaryKey(), businessId: text("business_id").notNull().references(() => businessesTable.id), providerMessageId: text("provider_message_id").notNull(), fromAddress: text("from_address").notNull(), toAddress: text("to_address").notNull(), subject: text("subject"), bodyText: text("body_text"), attachments: jsonb("attachments"), status: text("status").notNull().default("received"), createdAt: timestamp("created_at").notNull().defaultNow() }, (t) => ({ providerMessageUnique: unique("inbound_email_provider_message_unique").on(t.providerMessageId) }));
export const workspaceEmailConnectionsTable = pgTable("workspace_email_connections", { id: text("id").primaryKey(), businessId: text("business_id").notNull().references(() => businessesTable.id), inboundAddress: text("inbound_address").notNull().unique(), verificationTokenHash: text("verification_token_hash"), verifiedAt: timestamp("verified_at"), status: text("status").notNull().default("pending"), createdAt: timestamp("created_at").notNull().defaultNow() }, (t) => ({ businessUnique: uniqueIndex("workspace_email_connections_business_unique").on(t.businessId) }));

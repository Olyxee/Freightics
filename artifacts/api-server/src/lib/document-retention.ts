import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

export const DEFAULT_RETENTION_DAYS = 30;

export async function documentRetentionDays(businessId: string) {
  try {
    const result = await db.execute<{ days: number }>(sql`
      SELECT days FROM shipment_document_retention WHERE business_id = ${businessId}
    `);
    return result.rows[0]?.days ?? DEFAULT_RETENTION_DAYS;
  } catch (error) {
    const failure = error as { code?: string; cause?: { code?: string } };
    if ((failure.cause?.code ?? failure.code) === "42P01") return DEFAULT_RETENTION_DAYS;
    throw error;
  }
}

export function documentExpiry(createdAt: Date, days: number) {
  return new Date(createdAt.getTime() + days * 86_400_000);
}

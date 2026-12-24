import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import type { Request, Response, NextFunction } from "express";
import { SESSION_COOKIE, verifySession } from "./session";
import { DEMO_USER_ID, DEMO_BUSINESS_ID } from "../routes/auth";

export type AppRole = "owner" | "admin" | "staff";
const ROLE_RANK: Record<AppRole, number> = { staff: 1, admin: 2, owner: 3 };

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const token = (req as any).cookies?.[SESSION_COOKIE] as string | undefined;
  const payload = verifySession(token);
  if (!payload) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  // Demo session - fully hardcoded, no database needed.
  if (payload.userId === DEMO_USER_ID) {
    (req as any).businessId = DEMO_BUSINESS_ID;
    (req as any).userId = DEMO_USER_ID;
    (req as any).role = "owner" satisfies AppRole;
    next();
    return;
  }

  const user = await db.query.usersTable.findFirst({
    where: eq(usersTable.id, payload.userId),
  });
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  (req as any).businessId = user.businessId;
  (req as any).userId = user.id;
  (req as any).role = user.role as AppRole;
  next();
}

/** Require one of the listed roles. Role checks are enforced on the server. */
export function requireRole(...roles: AppRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const role = (req as any).role as AppRole | undefined;
    if (!role || !roles.includes(role)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  };
}

/** Require at least the supplied role in the owner/admin/staff hierarchy. */
export function requireMinimumRole(role: AppRole) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const actual = (req as any).role as AppRole | undefined;
    if (!actual || ROLE_RANK[actual] < ROLE_RANK[role]) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  };
}

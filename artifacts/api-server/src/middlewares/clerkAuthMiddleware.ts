import { getAuth } from "@clerk/express";
import type { NextFunction, Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, booksTable, usersTable, type User } from "@workspace/db";

declare global {
  namespace Express {
    interface Request {
      dbUser?: User;
    }
  }
}

/**
 * Keeps the local users table as the app-specific user record.
 *
 * Migrated accounts expose their original Replit subject in sessionClaims.userId,
 * so the existing users.id bridge remains stable. New Clerk accounts use the
 * Clerk id as their local id.
 */
export async function syncLocalUser(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  const auth = getAuth(req);
  if (!auth.userId) {
    next();
    return;
  }

  const claims = (auth.sessionClaims ?? {}) as Record<string, unknown>;
  const bridgeId =
    (typeof claims.userId === "string" && claims.userId) || auth.userId;

  let [dbUser] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, bridgeId))
    .limit(1);

  if (!dbUser) {
    const [inserted] = await db
      .insert(usersTable)
      .values({ id: bridgeId })
      .onConflictDoUpdate({
        target: usersTable.id,
        set: { id: bridgeId },
      })
      .returning();
    dbUser = inserted;
  }

  if (dbUser) req.dbUser = dbUser;
  next();
}

export function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!getAuth(req).userId || !req.dbUser) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

export function ownedBookWhere(req: Request, bookId: number) {
  return and(
    eq(booksTable.id, bookId),
    eq(booksTable.ownerId, req.dbUser?.id ?? ""),
  );
}

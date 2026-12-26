import { ACCESS_PREFIX, ACCESS_TTL, DEVICE_PREFIX, DEVICE_TTL, IDLE_TTL, verifyAccess } from "./browserSession";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { UserFacingError } from "./errors";
import { getValidTestSessionUser, isTestModeEnabled, isTestSessionToken } from "./testMode";

export const USER_SESSION_PREFIX = "ss_sess_";
/** Sessions are deliberately short-lived. A stolen browser credential expires quickly. */
export const USER_SESSION_TTL_MS = ACCESS_TTL;
export const MAX_USER_SESSIONS = 5;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

// Generate only in the action, outside Convex's deterministic mutation runtime.
export function generateSessionToken(): string {
  return USER_SESSION_PREFIX + hex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return hex(new Uint8Array(digest));
}

export async function findSession(ctx: QueryCtx, token: string) {
  if (token?.startsWith(ACCESS_PREFIX)) {
    const subject = await verifyAccess(token);
    const id = subject && ctx.db.normalizeId("userSessions", subject);
    const row = id ? await ctx.db.get(id) : null;
    return row?.token.startsWith(DEVICE_PREFIX) ? row : null;
  }
  if (!/^ss_sess_[0-9a-f]{64}$/.test(token)) return null;
  const hash = await hashToken(token);
  return ctx.db.query("userSessions").withIndex("by_token", q => q.eq("token", hash)).unique();
}

export function isSessionActive(session: { createdAt: number; expiresAt: number; token?: string; lastUsedAt?: number }, now = Date.now()): boolean {
  if (session.token?.startsWith(DEVICE_PREFIX)) {
    return session.createdAt <= now && session.expiresAt > now &&
      session.expiresAt <= session.createdAt + DEVICE_TTL &&
      (session.lastUsedAt ?? session.createdAt) + IDLE_TTL > now;
  }
  // Invalidate every legacy 30-day credential immediately, even a recent one.
  return session.createdAt <= now && session.expiresAt > now &&
    session.expiresAt <= session.createdAt + USER_SESSION_TTL_MS;
}

export async function revokeAllSessionsForUser(ctx: Pick<MutationCtx, "db">, userId: Id<"users">): Promise<void> {
  const sessions = await ctx.db.query("userSessions")
    .withIndex("by_user", q => q.eq("userId", userId)).collect();
  for (const session of sessions) await ctx.db.delete(session._id);
}

/** Resolve a bearer session to its account and current role. */
export async function requireSessionActor(
  ctx: QueryCtx,
  token: string,
): Promise<{ userId: Id<"users">; role: string }> {
  let userId: Id<"users"> | null = null;
  const session = await findSession(ctx, token);
  if (session && isSessionActive(session)) userId = session.userId;

  // Test-mode sessions are accepted only on the explicitly gated local deployment.
  if (!userId && isTestModeEnabled() && isTestSessionToken(token)) {
    userId = await getValidTestSessionUser(ctx, token);
  }
  if (!userId) throw new UserFacingError("Your session has expired. Sign in with Discord again to continue.");

  const user = await ctx.db.get(userId);
  if (!user) throw new UserFacingError("Your session has expired. Sign in with Discord again to continue.");
  const role = await ctx.db.get(user.roleId);
  if (!role) throw new UserFacingError("Your account role is unavailable.");
  return { userId: user._id, role: role.name };
}

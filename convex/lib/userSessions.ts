import type { QueryCtx } from "../_generated/server";

export const USER_SESSION_PREFIX = "ss_sess_";
export const USER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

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
  if (!/^ss_sess_[0-9a-f]{64}$/.test(token)) return null;
  const hash = await hashToken(token);
  return ctx.db.query("userSessions").withIndex("by_token", q => q.eq("token", hash)).unique();
}

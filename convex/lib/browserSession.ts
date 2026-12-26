import { SignJWT, jwtVerify } from "jose";
import type { Id } from "../_generated/dataModel";

export const DEVICE_PREFIX = "device:";
export const DEVICE_TTL = 30 * 86_400_000;
export const IDLE_TTL = 7 * 86_400_000;
export const ACCESS_TTL = 15 * 60_000;
export const ACCESS_PREFIX = "ss_sess_v2.";
const audience = "stewardsync-convex";

export function signingKey() {
  const secret = process.env["SESSION_SIGNING_KEY"];
  if (!secret || secret.length < 32) throw new Error("Session signing key is not configured");
  return new TextEncoder().encode(secret);
}

// Only the session reference travels in the short-lived token. Every operation
// still checks the database for revocation, expiry, and the current account role.
export async function issueAccess(sessionId: Id<"userSessions">, userId: Id<"users">, deadline: number) {
  const now = Date.now();
  const expiresAt = Math.floor(Math.min(now + ACCESS_TTL, deadline) / 1000) * 1000;
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(sessionId)
    .setAudience(audience)
    .setIssuedAt(Math.floor(now / 1000))
    .setExpirationTime(expiresAt / 1000)
    .sign(signingKey());
  return { sessionToken: ACCESS_PREFIX + jwt, userId, sessionId, expiresAt, deviceExpiresAt: deadline };
}

export async function verifyAccess(token: string) {
  if (!token.startsWith(ACCESS_PREFIX) || token.length > 1024) return null;
  try {
    const { payload } = await jwtVerify(token.slice(ACCESS_PREFIX.length), signingKey(), {
      algorithms: ["HS256"], typ: "JWT", audience, requiredClaims: ["sub", "exp", "iat"],
      maxTokenAge: ACCESS_TTL / 1000,
    });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}

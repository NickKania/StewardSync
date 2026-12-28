import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { verifiedProfile } from "../auth";
import { DEVICE_PREFIX, DEVICE_TTL, IDLE_TTL, issueAccess, signingKey } from "./browserSession";
import { generateSessionToken, hashToken } from "./userSessions";
import { UserFacingError } from "./errors";

const COOKIE = "__Host-ss-device";
const attributes = "Path=/; Secure; HttpOnly; SameSite=Strict";

export async function handleSessionRequest(ctx: ActionCtx, request: Request): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "private, no-store", "Vary": "Cookie" });
  const empty = (status: number) => new Response(null, { status, headers });
  // Same-origin requests only. The proxy forwards the custom header and this
  // route deliberately supplies no CORS preflight or access-control headers.
  const site = request.headers.get("Sec-Fetch-Site");
  if (request.method !== "POST" || request.headers.get("X-StewardSync") !== "session" ||
      (site && site !== "same-origin") ||
      request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return empty(403);
  const body = await request.json().catch(() => null);
  const operation = body?.operation;
  if (!["login", "refresh", "logout"].includes(operation)) return empty(400);
  const secret = request.headers.get("Cookie")?.split(";").map(item => item.trim())
    .find(item => item.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
  const deviceHash = secret && /^[a-f0-9]{64}$/.test(secret)
    ? DEVICE_PREFIX + await hashToken(secret) : undefined;
  try {
    if (operation === "logout") {
      if (deviceHash) await ctx.runMutation(internal.auth.useDevice, { tokenHash: deviceHash, logout: true });
      headers.set("Set-Cookie", `${COOKIE}=; ${attributes}; Max-Age=0`);
      return empty(204);
    }

    if (operation === "login") {
      signingKey();
      if (typeof body.discordAccessToken !== "string" || body.discordAccessToken.length > 2048) return empty(400);
      const profile = await verifiedProfile(body.discordAccessToken);
      const value = generateSessionToken().slice(-64);
      const row = await ctx.runMutation(internal.auth.issueSession, {
        ...profile, tokenHash: DEVICE_PREFIX + await hashToken(value), replaceHash: deviceHash,
      });
      const access = await issueAccess(row.sessionId, row.userId, row.expiresAt - DEVICE_TTL + IDLE_TTL);
      headers.set("Set-Cookie", `${COOKIE}=${value}; ${attributes}; Max-Age=${DEVICE_TTL / 1000}`);
      return Response.json(access, { headers });
    }
    if (!deviceHash) return empty(401);
    signingKey();
    const row = await ctx.runMutation(internal.auth.useDevice, {
      tokenHash: deviceHash, logout: false, idle: body.idle === true,
    });
    if (!row) return empty(401);
    return Response.json(await issueAccess(row.sessionId, row.userId, row.expiresAt), { headers });
  } catch (error) {
    if (error instanceof UserFacingError) {
      console.warn("Session request rejected:", error.message);
      return empty(401);
    }
    console.error("Session request failed:", error instanceof Error ? error.message : "Unknown error");
    return empty(503);
  }
}

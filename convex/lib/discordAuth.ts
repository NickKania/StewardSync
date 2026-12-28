import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { AGENT_TOKEN_PREFIX } from "./agentTokens";
import { USER_SESSION_PREFIX } from "./userSessions";
import { UserFacingError } from "./errors";
import { TEST_MODE_SESSION_PREFIX, isTestModeEnabled, isTestSessionToken } from "./testMode";

const ALLOWED_DISCORD_SCOPES = new Set(["identify", "email"]);

type DiscordAuthorization = {
  application?: { id?: unknown };
  scopes?: unknown;
  expires?: unknown;
  user?: unknown;
};

/** Verify the token owner and the grant issued to this application. */
export async function fetchDiscordProfile(accessToken: string) {
  if (!accessToken || /\s/.test(accessToken) ||
      [TEST_MODE_SESSION_PREFIX, USER_SESSION_PREFIX, AGENT_TOKEN_PREFIX].some(prefix => accessToken.startsWith(prefix))) {
    throw new UserFacingError("Sign in with Discord again to continue");
  }
  const expectedApplicationId = process.env["DISCORD_CLIENT_ID"]?.trim();
  if (!expectedApplicationId) {
    throw new UserFacingError("Discord sign-in is not configured");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  let response: Response;
  let authorization: DiscordAuthorization | undefined;
  try {
    response = await fetch("https://discord.com/api/oauth2/@me", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });
    if (response.ok) authorization = await response.json() as DiscordAuthorization;
  } catch {
    throw new UserFacingError("Unable to verify Discord sign-in. Please try again");
  } finally {
    clearTimeout(timeout);
  }
  if (response.status === 401 || response.status === 403) {
    throw new UserFacingError("Sign in with Discord again to continue");
  }
  if (!response.ok) {
    throw new UserFacingError("Unable to verify Discord sign-in. Please try again");
  }
  if (!authorization || typeof authorization !== "object") {
    throw new UserFacingError("Unable to verify Discord identity");
  }

  const applicationId = authorization.application && typeof authorization.application === "object"
    && typeof authorization.application.id === "string" ? authorization.application.id : undefined;
  const scopes = authorization.scopes;
  if (applicationId !== expectedApplicationId) {
    throw new UserFacingError("This Discord sign-in was issued for another application");
  }
  // Discord retains previously granted scopes on returning users even when the
  // client requests only `identify`, so allow legacy `email` grants while never
  // reading or storing the email field.
  if (
    !Array.isArray(scopes) ||
    scopes.length === 0 ||
    !scopes.every((scope): scope is string => typeof scope === "string" && ALLOWED_DISCORD_SCOPES.has(scope)) ||
    !scopes.includes("identify")
  ) {
    throw new UserFacingError("StewardSync requires the Discord identify permission");
  }
  if (typeof authorization.expires !== "string") {
    throw new UserFacingError("Unable to verify Discord sign-in expiry");
  }
  const expiresAt = Date.parse(authorization.expires);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new UserFacingError("Your Discord sign-in has expired");
  }
  const rawProfile = authorization.user && typeof authorization.user === "object"
    ? authorization.user as Record<string, unknown> : null;
  if (!rawProfile) throw new UserFacingError("Unable to verify Discord identity");
  if (typeof rawProfile["id"] !== "string" || !/^\d+$/.test(rawProfile["id"])) {
    throw new UserFacingError("Unable to verify Discord identity");
  }
  return {
    id: rawProfile["id"],
    username: typeof rawProfile["username"] === "string" ? rawProfile["username"] : undefined,
    name: typeof rawProfile["global_name"] === "string" ? rawProfile["global_name"] : undefined,
    avatar: typeof rawProfile["avatar"] === "string" ? rawProfile["avatar"] : undefined,
  };
}

export async function requireCorrectionActor(
  ctx: Pick<ActionCtx, "runQuery">,
  accessToken: string,
): Promise<{ userId: Id<"users">; testSessionToken?: string }> {
  if (accessToken.startsWith(USER_SESSION_PREFIX)) {
    const userId = await ctx.runQuery(internal.auth.resolveUserSession, { sessionToken: accessToken });
    if (!userId) throw new UserFacingError("Your session has expired. Sign in with Discord again to continue.");
    return { userId };
  }
  if (accessToken.startsWith(TEST_MODE_SESSION_PREFIX)) {
    if (!isTestModeEnabled()) throw new UserFacingError("Test mode is disabled");
    if (!isTestSessionToken(accessToken)) throw new UserFacingError("A valid test mode session is required to make corrections");
    const userId = await ctx.runQuery(internal.testMode.resolveTestSession, { token: accessToken });
    if (!userId) throw new UserFacingError("A valid test mode session is required to make corrections");
    return { userId, testSessionToken: accessToken };
  }
  throw new UserFacingError("A verified StewardSync session is required to continue");
}

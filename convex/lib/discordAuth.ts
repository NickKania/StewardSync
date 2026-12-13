import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { api, internal } from "../_generated/api";
import { USER_SESSION_PREFIX } from "./userSessions";
import { UserFacingError } from "./errors";
import { TEST_MODE_SESSION_PREFIX, isTestModeEnabled, isTestSessionToken } from "./testMode";

export async function fetchDiscordProfile(accessToken: string) {
  if (!accessToken || /\s/.test(accessToken) || accessToken.startsWith(TEST_MODE_SESSION_PREFIX) || accessToken.startsWith(USER_SESSION_PREFIX)) {
    throw new UserFacingError("Sign in with Discord again to continue");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  let response: Response;
  let profile: unknown;
  try {
    response = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });
    if (response.ok) profile = await response.json();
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
  if (!profile || typeof profile !== "object" || !("id" in profile) ||
    typeof profile.id !== "string" || !/^\d+$/.test(profile.id)) {
    throw new UserFacingError("Unable to verify Discord identity");
  }
  return {
    id: profile.id,
    username: "username" in profile && typeof profile.username === "string" ? profile.username : undefined,
    name: "global_name" in profile && typeof profile.global_name === "string" ? profile.global_name : undefined,
    avatar: "avatar" in profile && typeof profile.avatar === "string" ? profile.avatar : undefined,
  };
}

/** Resolve the actor from Discord, never from a caller-selected StewardSync ID. */
export async function requireDiscordUser(
  ctx: Pick<ActionCtx, "runQuery">,
  accessToken: string,
): Promise<Id<"users">> {
  const profile = await fetchDiscordProfile(accessToken);
  const user = await ctx.runQuery(api.auth.getUserByDiscordId, { discordId: profile.id });
  if (!user) throw new UserFacingError("No StewardSync account exists for this Discord user");
  return user._id;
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
  if (!accessToken.startsWith(TEST_MODE_SESSION_PREFIX)) {
    return { userId: await requireDiscordUser(ctx, accessToken) };
  }

  if (!isTestModeEnabled()) throw new UserFacingError("Test mode is disabled");
  if (!isTestSessionToken(accessToken)) throw new UserFacingError("A valid test mode session is required to make corrections");
  const userId = await ctx.runQuery(internal.testMode.resolveTestSession, { token: accessToken });
  if (!userId) throw new UserFacingError("A valid test mode session is required to make corrections");
  return { userId, testSessionToken: accessToken };
}

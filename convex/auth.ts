import { DEVICE_PREFIX, DEVICE_TTL, IDLE_TTL } from "./lib/browserSession";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { v, type ObjectType } from "convex/values";
import { fetchDiscordProfile } from "./lib/discordAuth";
import { UserFacingError } from "./lib/errors";
import {
  findSession, generateSessionToken, hashToken, isSessionActive, MAX_USER_SESSIONS, requireSessionActor, revokeAllSessionsForUser,
  USER_SESSION_TTL_MS,
} from "./lib/userSessions";

const profileArgs = {
  name: v.string(),
  avatarUrl: v.optional(v.string()),
  discordId: v.string(),
  discordUsername: v.optional(v.string()),
};

async function upsertUser(ctx: MutationCtx, args: ObjectType<typeof profileArgs>) {
  // Check if user exists by Discord ID
  const existingUser = await ctx.db
    .query("users")
    .withIndex("by_discord_id", (q) => q.eq("discordId", args.discordId))
    .first();

  if (existingUser) {
    const updates = Object.fromEntries(
      Object.entries({
        name: args.name,
        avatarUrl: args.avatarUrl,
        discordUsername: args.discordUsername,
      }).filter(([_, value]) => value !== undefined),
    );

    if (Object.keys(updates).length > 0) {
      await ctx.db.patch(existingUser._id, updates);
    }

    return existingUser._id;
  }

  // Get default role (driver)
  let defaultRole = await ctx.db
    .query("roles")
    .withIndex("by_name", (q) => q.eq("name", "driver"))
    .first();

  // Create default role if it doesn't exist
  if (!defaultRole) {
    const roleId = await ctx.db.insert("roles", {
      name: "driver",
      displayName: "Driver",
    });
    defaultRole = await ctx.db.get(roleId);
  }

  // Create new user
  const userId = await ctx.db.insert("users", {
    name: args.name,
    avatarUrl: args.avatarUrl,
    discordId: args.discordId,
    discordUsername: args.discordUsername,
    roleId: defaultRole!._id,
    createdAt: Date.now(),
  });

  return userId;
}

async function currentUser(ctx: QueryCtx, userId: Id<"users">) {
  const user = await ctx.db.get(userId);
  if (!user) return null;
  const role = await ctx.db.get(user.roleId);
  // Never return private notes or internal account fields as part of session restore.
  return {
    _id: user._id,
    name: user.name,
    roleId: user.roleId,
    avatarUrl: user.avatarUrl,
    discordId: user.discordId,
    discordUsername: user.discordUsername,
    officialName: user.officialName,
    createdAt: user.createdAt,
    role,
  };
}

export async function verifiedProfile(discordAccessToken: string) {
  const profile = await fetchDiscordProfile(discordAccessToken);
  if (!profile.username) throw new UserFacingError("Unable to verify Discord identity");
  return {
    discordId: profile.id, discordUsername: profile.username,
    name: profile.name || profile.username,
    avatarUrl: profile.avatar
      ? `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.png`
      : undefined,
  };
}

export const createDiscordSession = action({
  args: { discordAccessToken: v.string() },
  handler: async (ctx, { discordAccessToken }): Promise<{
    sessionToken: string; expiresAt: number; userId: Id<"users">;
  }> => {
    const profile = await verifiedProfile(discordAccessToken);
    const sessionToken = generateSessionToken();
    const { userId, expiresAt } = await ctx.runMutation(internal.auth.issueSession, {
      tokenHash: await hashToken(sessionToken), ...profile,
    });
    return { userId, expiresAt, sessionToken };
  },
});

export const issueSession = internalMutation({
  args: { ...profileArgs, tokenHash: v.string(), replaceHash: v.optional(v.string()) },
  handler: async (ctx, { tokenHash, replaceHash, ...profile }) => {
    if (replaceHash?.startsWith(DEVICE_PREFIX)) {
      const prior = await ctx.db.query("userSessions").withIndex("by_token", q => q.eq("token", replaceHash)).unique();
      if (prior) await ctx.db.delete(prior._id);
    }
    const userId = await upsertUser(ctx, profile);
    const now = Date.now();
    const sessions = await ctx.db.query("userSessions")
      .withIndex("by_user", q => q.eq("userId", userId)).collect();
    const active = sessions.filter(session => isSessionActive(session, now))
      .sort((a, b) => b.createdAt - a.createdAt);
    for (const session of sessions.filter(session => !isSessionActive(session, now))) await ctx.db.delete(session._id);
    for (const session of active.slice(MAX_USER_SESSIONS - 1)) await ctx.db.delete(session._id);
    const expiresAt = now + (tokenHash.startsWith(DEVICE_PREFIX) ? DEVICE_TTL : USER_SESSION_TTL_MS);
    const sessionId = await ctx.db.insert("userSessions", {
      token: tokenHash, userId, createdAt: now, lastUsedAt: now, expiresAt,
    });
    // Expiration is also scheduled so reactive clients lose access promptly even
    // when the browser remains open and no subsequent request is made.
    await ctx.scheduler.runAt(expiresAt, internal.auth.expireSession, { sessionId });
    return { userId, expiresAt, sessionId };
  },
});

export const useDevice = internalMutation({
  args: { tokenHash: v.string(), logout: v.boolean(), idle: v.optional(v.boolean()) },
  handler: async (ctx, { tokenHash, logout, idle }) => {
    if (!tokenHash.startsWith(DEVICE_PREFIX)) return null;
    const row = await ctx.db.query("userSessions").withIndex("by_token", q => q.eq("token", tokenHash)).unique();
    if (!row) return null;
    const now = Date.now();
    if (logout || !isSessionActive(row, now) || !await ctx.db.get(row.userId)) {
      await ctx.db.delete(row._id);
      return null;
    }
    const lastUsedAt = !idle && now - row.lastUsedAt >= 60_000 ? now : row.lastUsedAt;
    if (lastUsedAt !== row.lastUsedAt) await ctx.db.patch(row._id, { lastUsedAt });
    return { sessionId: row._id, userId: row.userId, expiresAt: Math.min(row.expiresAt, lastUsedAt + IDLE_TTL) };
  },
});

export const expireSession = internalMutation({
  args: { sessionId: v.id("userSessions") },
  handler: async (ctx, { sessionId }) => {
    const session = await ctx.db.get(sessionId);
    if (session && session.expiresAt <= Date.now()) await ctx.db.delete(sessionId);
  },
});

const sessionArgs = { sessionToken: v.string() };

export const resolveUserSession = internalQuery({
  args: sessionArgs,
  handler: async (ctx, { sessionToken }) => {
    const session = await findSession(ctx, sessionToken);
    if (!session || !isSessionActive(session)) return null;
    return (await ctx.db.get(session.userId))?._id ?? null;
  },
});

export const getSessionUser = query({
  args: sessionArgs,
  handler: async (ctx, { sessionToken }) => {
    const actor = await requireSessionActor(ctx, sessionToken).catch(() => null);
    return actor ? currentUser(ctx, actor.userId) : null;
  },
});

// Possession of the token only authorizes deleting that exact session.
export const revokeSession = mutation({
  args: sessionArgs,
  handler: async (ctx, { sessionToken }) => {
    const session = await findSession(ctx, sessionToken);
    if (session) await ctx.db.delete(session._id);
  },
});

export const listSessions = query({
  args: sessionArgs,
  handler: async (ctx, { sessionToken }) => {
    const actor = await requireSessionActor(ctx, sessionToken);
    const now = Date.now();
    const current = await findSession(ctx, sessionToken);
    const sessions = await ctx.db.query("userSessions")
      .withIndex("by_user", q => q.eq("userId", actor.userId)).collect();
    return sessions
      .filter(session => isSessionActive(session, now))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(session => ({
        _id: session._id,
        createdAt: session.createdAt,
        lastUsedAt: session.lastUsedAt,
        expiresAt: Math.min(session.expiresAt, session.lastUsedAt + IDLE_TTL),
        current: session._id === current?._id,
      }));
  },
});

export const revokeAllSessions = mutation({
  args: sessionArgs,
  handler: async (ctx, { sessionToken }) => {
    const actor = await requireSessionActor(ctx, sessionToken);
    await revokeAllSessionsForUser(ctx, actor.userId);
  },
});

export const revokeOtherSession = mutation({
  args: { ...sessionArgs, sessionId: v.id("userSessions") },
  handler: async (ctx, { sessionToken, sessionId }) => {
    const actor = await requireSessionActor(ctx, sessionToken);
    const target = await ctx.db.get(sessionId);
    if (!target || target.userId !== actor.userId || target._id === (await findSession(ctx, sessionToken))?._id) {
      throw new UserFacingError("Select another active session on your account.");
    }
    await ctx.db.delete(sessionId);
  },
});

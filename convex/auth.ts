import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { v, type ObjectType } from "convex/values";
import { fetchDiscordProfile } from "./lib/discordAuth";
import { UserFacingError } from "./lib/errors";
import { findSession, generateSessionToken, hashToken, USER_SESSION_TTL_MS } from "./lib/userSessions";

const profileArgs = {
  name: v.string(),
  avatarUrl: v.optional(v.string()),
  discordId: v.string(),
  discordUsername: v.optional(v.string()),
};

export const getOrCreateUser = mutation({ args: profileArgs, handler: upsertUser });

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

    await linkDriversByDiscordUsername(
      ctx,
      existingUser._id,
      args.discordUsername,
    );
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

  await linkDriversByDiscordUsername(
    ctx,
    userId,
    args.discordUsername,
  );
  return userId;
}

const linkDriversByDiscordUsername = async (
  ctx: MutationCtx,
  userId: Id<"users">,
  discordUsername?: string,
): Promise<void> => {
  let matchedDrivers: Doc<"drivers">[] = [];

  if (discordUsername) {
    matchedDrivers = await ctx.db
      .query("drivers")
      .withIndex("by_username", (q) => q.eq("username", discordUsername))
      .collect();
  }

  // Get the user to check if they have an officialName
  const user = await ctx.db.get(userId);

  await Promise.all(
    matchedDrivers.map(async (driver) => {
      if (driver.userId && driver.userId !== userId) {
        return;
      }

      if (!driver.userId) {
        await ctx.db.patch(driver._id, { userId });

        // Auto-populate officialName on first driver link if user doesn't have one
        if (user && !user.officialName) {
          await ctx.db.patch(userId, { officialName: driver.driverName });
        }
      }
    }),
  );
};

async function currentUser(ctx: QueryCtx, userId: Id<"users">) {
  const user = await ctx.db.get(userId);
  return user ? { ...user, role: await ctx.db.get(user.roleId) } : null;
}

export const getCurrentUser = query({
  args: { userId: v.optional(v.id("users")) },
  handler: (ctx, { userId }) => userId ? currentUser(ctx, userId) : null,
});

export const createDiscordSession = action({
  args: { discordAccessToken: v.string() },
  handler: async (ctx, { discordAccessToken }): Promise<{
    sessionToken: string; expiresAt: number; userId: Id<"users">;
  }> => {
    const profile = await fetchDiscordProfile(discordAccessToken);
    if (!profile.username) throw new UserFacingError("Unable to verify Discord identity");
    const sessionToken = generateSessionToken();
    const session = await ctx.runMutation(internal.auth.issueSession, {
      tokenHash: await hashToken(sessionToken),
      discordId: profile.id,
      discordUsername: profile.username,
      name: profile.name || profile.username,
      avatarUrl: profile.avatar
        ? `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.png`
        : undefined,
    });
    return { ...session, sessionToken };
  },
});

export const issueSession = internalMutation({
  args: { ...profileArgs, tokenHash: v.string() },
  handler: async (ctx, { tokenHash, ...profile }) => {
    const userId = await upsertUser(ctx, profile);
    const now = Date.now();
    const sessions = await ctx.db.query("userSessions")
      .withIndex("by_user", q => q.eq("userId", userId)).collect();
    for (const session of sessions) {
      if (session.expiresAt <= now) await ctx.db.delete(session._id);
    }
    const expiresAt = now + USER_SESSION_TTL_MS;
    await ctx.db.insert("userSessions", {
      token: tokenHash, userId, createdAt: now, lastUsedAt: now, expiresAt,
    });
    return { userId, expiresAt };
  },
});

const sessionArgs = { sessionToken: v.string() };

export const resolveUserSession = internalQuery({
  args: sessionArgs,
  handler: async (ctx, { sessionToken }) => {
    const session = await findSession(ctx, sessionToken);
    if (!session || session.expiresAt <= Date.now()) return null;
    return (await ctx.db.get(session.userId))?._id ?? null;
  },
});

export const getSessionUser = query({
  args: sessionArgs,
  handler: async (ctx, { sessionToken }) => {
    const session = await findSession(ctx, sessionToken);
    if (!session || session.expiresAt <= Date.now()) return null;
    return currentUser(ctx, session.userId);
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

export const getUserByDiscordId = query({
  args: { discordId: v.string() },
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_discord_id", (q) => q.eq("discordId", args.discordId))
      .first();

    if (!user) {
      return null;
    }

    const role = await ctx.db.get(user.roleId);

    return {
      ...user,
      role,
    };
  },
});

export const getDevUsers = query({
  args: {},
  handler: async (ctx) => {
    const users = await ctx.db.query("users").collect();

    // Filter for demo/dev users (those with discordId starting with "demo-")
    const devUsers = users.filter((user) =>
      user.discordId?.startsWith("demo-"),
    );

    // Get roles for each user
    const usersWithRoles = await Promise.all(
      devUsers.map(async (user) => {
        const role = await ctx.db.get(user.roleId);
        return {
          ...user,
          role,
        };
      }),
    );

    return usersWithRoles;
  },
});

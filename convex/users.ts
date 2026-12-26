import { recordChange } from "./lib/audit";
import { protectedMutation, protectedQuery } from "./lib/protected";
import { v } from "convex/values";
import { requireRole } from "./lib/auth";
import { UserFacingError } from "./lib/errors";
import { revokeAllSessionsForUser } from "./lib/userSessions";

export const list = protectedQuery({
  args: {},
  handler: async (ctx) => {
    if (!["steward", "head_steward", "event_manager", "league_manager"].includes(ctx.actor.role)) {
      throw new UserFacingError("Unauthorized");
    }
    const [users, roles] = await Promise.all([
      ctx.db.query("users").collect(),
      ctx.db.query("roles").collect(),
    ]);
    const rolesById = new Map(roles.map((role) => [role._id, role]));
    return users.map((user) => ({
      _id: user._id,
      name: user.name,
      avatarUrl: user.avatarUrl,
      roleId: user.roleId,
      officialName: user.officialName,
      createdAt: user.createdAt,
      role: rolesById.get(user.roleId) ?? null,
    }));
  },
});

export const getById = protectedQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    if (ctx.actor.userId !== args.userId && ctx.actor.role !== "league_manager" &&
        !["event_manager", "head_steward", "steward"].includes(ctx.actor.role)) {
      throw new UserFacingError("Unauthorized");
    }
    const user = await ctx.db.get(args.userId);
    if (!user) return null;

    const role = await ctx.db.get(user.roleId);
    return {
      _id: user._id,
      name: user.name,
      avatarUrl: user.avatarUrl,
      roleId: user.roleId,
      officialName: user.officialName,
      createdAt: user.createdAt,
      role,
    };
  },
});

export const updateRole = protectedMutation("currentUserId")({
  args: {
    userId: v.id("users"),
    roleId: v.id("roles"),
    currentUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const { userId, roleId, currentUserId } = args;

    // Verify current user is league_manager
    await requireRole(ctx, currentUserId, ["league_manager"]);

    // Prevent self-role changes
    if (userId === currentUserId) {
      throw new UserFacingError("Cannot change your own role");
    }

    // Verify role exists
    const role = await ctx.db.get(roleId);
    if (!role) {
      throw new Error("Role not found");
    }

    await ctx.db.patch(userId, { roleId });
    // A role change changes the account's authorization boundary. Require a
    // fresh authenticated session so existing browser credentials cannot retain
    // the previous privileges.
    await revokeAllSessionsForUser(ctx, userId);
    return userId;
  },
});

export const listRoles = protectedQuery({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("roles").collect();
  },
});

export const listStewards = protectedQuery({
  args: {},
  handler: async (ctx) => {
    if (!["steward", "head_steward", "event_manager", "league_manager"].includes(ctx.actor.role)) {
      throw new UserFacingError("Unauthorized");
    }
    const [users, roles] = await Promise.all([
      ctx.db.query("users").collect(),
      ctx.db.query("roles").collect(),
    ]);
    const stewardRoles = new Map(roles
      .filter((role) => ["steward", "head_steward", "league_manager"].includes(role.name))
      .map((role) => [role._id, role]));
    return users.flatMap((user) => {
      const role = stewardRoles.get(user.roleId);
      return role ? [{
        _id: user._id,
        name: user.name,
        avatarUrl: user.avatarUrl,
        roleId: user.roleId,
        officialName: user.officialName,
        discordUsername: user.discordUsername,
        createdAt: user.createdAt,
        role,
      }] : [];
    });
  },
});

export const updateOfficialName = protectedMutation("currentUserId")({
  args: {
    userId: v.id("users"),
    officialName: v.string(),
    currentUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const { userId, officialName, currentUserId } = args;

    // Verify current user is event_manager or higher
    await requireRole(ctx, currentUserId, ["event_manager", "league_manager"]);

    // Trim whitespace, store undefined for empty string
    const trimmed = officialName.trim();
    await ctx.db.patch(userId, {
      officialName: trimmed || undefined,
    });

    return userId;
  },
});

export const updateNote = protectedMutation("currentUserId")({
  args: {
    userId: v.id("users"),
    note: v.string(),
    currentUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const { userId, note, currentUserId } = args;

    // Verify current user is steward or higher
    await requireRole(ctx, currentUserId, ["steward"]);

    const trimmed = note.trim();
    await ctx.db.patch(userId, {
      note: trimmed || undefined,
    });

    return userId;
  },
});

/** Revoke all browser credentials for a suspected compromise without changing roles. */
export const revokeUserSessions = protectedMutation("currentUserId")({
  args: { currentUserId: v.id("users"), userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    await requireRole(ctx, ctx.actor.userId, ["league_manager"]);
    if (userId === ctx.actor.userId) throw new UserFacingError("Use your account menu to sign yourself out.");
    if (!await ctx.db.get(userId)) throw new UserFacingError("User not found");
    await revokeAllSessionsForUser(ctx, userId);
    await recordChange(ctx, {
      tableName: "users", documentId: userId, fieldName: "sessionsRevokedAt",
      toValue: Date.now(), changedByUserId: ctx.actor.userId,
    });
  },
});

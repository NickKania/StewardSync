import { internalMutation } from "./_generated/server";
import { protectedMutation, protectedQuery } from "./lib/protected";
import { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { hasMinimumRole, requireRole } from "./lib/auth";
import { UserFacingError } from "./lib/errors";

export const getBySteamId = protectedQuery({
  args: { steamId: v.string() },
  handler: async (ctx, args) => {
    if (!hasMinimumRole(ctx.actor.role, "steward")) throw new UserFacingError("Unauthorized");
    const mapping = await ctx.db
      .query("steamUserMappings")
      .withIndex("by_steam_id", (q) => q.eq("steamId", args.steamId))
      .first();
    return mapping ? {
      _id: mapping._id,
      steamId: mapping.steamId,
      userId: mapping.userId,
      isBanned: mapping.isBanned,
    } : null;
  },
});

export const getByUserId = protectedQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    if (args.userId !== ctx.actor.userId && !hasMinimumRole(ctx.actor.role, "steward")) {
      throw new UserFacingError("Unauthorized");
    }
    const mappings = await ctx.db
      .query("steamUserMappings")
      .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
      .collect();
    return mappings.map((mapping) => ({
      _id: mapping._id,
      steamId: mapping.steamId,
      userId: mapping.userId,
      isBanned: mapping.isBanned,
    }));
  },
});

export const create = internalMutation({
  args: {
    steamId: v.string(),
    userId: v.id("users"),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("steamUserMappings")
      .withIndex("by_steam_id", (q) => q.eq("steamId", args.steamId))
      .first();

    if (existing) {
      throw new UserFacingError(`Steam ID ${args.steamId} is already associated with another user`);
    }

    await ctx.db.insert("steamUserMappings", {
      steamId: args.steamId,
      userId: args.userId,
      isBanned: false,
      note: args.note,
      createdAt: Date.now(),
    });
  },
});

export const deleteBySteamId = internalMutation({
  args: { steamId: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("steamUserMappings")
      .withIndex("by_steam_id", (q) => q.eq("steamId", args.steamId))
      .first();

    if (existing) {
      await ctx.db.delete(existing._id);
    }
  },
});

export const updateNote = internalMutation({
  args: {
    steamId: v.string(),
    note: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("steamUserMappings")
      .withIndex("by_steam_id", (q) => q.eq("steamId", args.steamId))
      .first();

    if (!existing) {
      throw new UserFacingError("Steam ID mapping not found");
    }

    await ctx.db.patch(existing._id, { note: args.note });
  },
});

export const toggleBan = internalMutation({
  args: {
    steamId: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("steamUserMappings")
      .withIndex("by_steam_id", (q) => q.eq("steamId", args.steamId))
      .first();

    if (!existing) {
      throw new UserFacingError("Steam ID mapping not found");
    }

    await ctx.db.patch(existing._id, { isBanned: !existing.isBanned });
  },
});

export const updateUserAssociation = protectedMutation("currentUserId")({
  args: {
    steamId: v.string(),
    oldUserId: v.id("users"),
    newUserId: v.id("users"),
    currentUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    await requireRole(ctx, args.currentUserId as Id<"users">, ["steward"]);
    const existing = await ctx.db
      .query("steamUserMappings")
      .withIndex("by_steam_id", (q) => q.eq("steamId", args.steamId))
      .first();

    if (!existing) {
      throw new UserFacingError("Steam ID mapping not found");
    }
    if (existing.userId !== args.oldUserId) {
      throw new UserFacingError("Steam ID mapping no longer belongs to the expected user");
    }

    await ctx.db.patch(existing._id, { userId: args.newUserId });
  },
});

import type { MutationCtx } from "./_generated/server";
import { protectedQuery as query, protectedMutation } from "./lib/protected";
import { v } from "convex/values";
import { UserFacingError } from "./lib/errors";
import { requireRole } from "./lib/auth";
import { Id } from "./_generated/dataModel";

export const listBySeries = query({
  args: { seriesId: v.id("series") },
  handler: async (ctx, args) => {
    const driverClasses = await ctx.db
      .query("driverClasses")
      .withIndex("by_series", (q) => q.eq("seriesId", args.seriesId))
      .collect();

    return driverClasses.sort((a, b) => a.className.localeCompare(b.className));
  },
});

export async function getOrCreateDriverClass(
  ctx: MutationCtx,
  args: { seriesId: Id<"series">; className: string },
) {
  const existing = await ctx.db
    .query("driverClasses")
    .withIndex("by_series_class", (q) =>
      q.eq("seriesId", args.seriesId).eq("className", args.className)
    )
    .first();

  if (existing) {
    return { action: "existing" as const, driverClassId: existing._id };
  }

  const driverClassId = await ctx.db.insert("driverClasses", {
    seriesId: args.seriesId,
    className: args.className,
    displayName: args.className,
    createdAt: Date.now(),
  });

  return { action: "created" as const, driverClassId };
}

export const updateDisplayName = protectedMutation("currentUserId")({
  args: {
    currentUserId: v.id("users"),
    id: v.id("driverClasses"),
    displayName: v.string(),
  },
  handler: async (ctx, args) => {
    const { currentUserId, id, displayName } = args;
    await requireRole(ctx, currentUserId as Id<"users">, ["event_manager", "league_manager"]);
    const driverClass = await ctx.db.get(id);
    if (!driverClass) {
      throw new UserFacingError("Driver class not found");
    }

    await ctx.db.patch(id, {
      displayName,
    });

    return id;
  },
});

export const getDriverClassesWithUsage = query({
  args: { seriesId: v.id("series") },
  handler: async (ctx, args) => {
    const driverClasses = await ctx.db
      .query("driverClasses")
      .withIndex("by_series", (q) => q.eq("seriesId", args.seriesId))
      .collect();

    const classesWithUsage = await Promise.all(
      driverClasses.map(async (driverClass) => {
        const driversCount = await ctx.db
          .query("drivers")
          .withIndex("by_driver_class", (q) =>
            q.eq("driverClassId", driverClass._id)
          )
          .collect()
          .then((drivers) => drivers.length);

        return {
          ...driverClass,
          driversCount,
        };
      })
    );

    return classesWithUsage.sort((a, b) =>
      a.className.localeCompare(b.className)
    );
  },
});

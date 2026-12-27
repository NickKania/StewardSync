import { protectedMutation } from "./lib/protected";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { requireExactRole } from "./lib/auth";

export const createDriverMeetingThread = protectedMutation("userId")({
  args: {
    driverId: v.id("drivers"),
    initialMessage: v.string(),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.userId, ["head_steward", "league_manager"]);

    const driver = await ctx.db.get(args.driverId);
    if (!driver) {
      throw new Error("Driver not found");
    }

    const linkedUser = driver.userId ? await ctx.db.get(driver.userId) : null;
    if (!linkedUser || !linkedUser.discordId) {
      throw new Error("Driver must have a linked Discord account");
    }

    const creatingUser = await ctx.db.get(args.userId);
    if (!creatingUser?.discordId) {
      throw new Error("Your Discord account must be linked");
    }

    const series = driver.championshipId ? await ctx.db.get(driver.championshipId) : null;
    const seriesName = series?.name ?? "Unknown Series";

    await ctx.scheduler.runAfter(0, internal.driverMeetingDiscord.createDriverMeetingThreadAction, {
      driverLabel: driver.officialName || driver.driverName || "Unknown Driver",
      driverNumber: driver.driverNumber,
      seriesName,
      driverDiscordId: linkedUser.discordId,
      creatorDiscordId: creatingUser.discordId,
      creatorName: creatingUser.officialName || creatingUser.name || "Staff",
      initialMessage: args.initialMessage,
    });

    return {
      success: true,
    };
  },
});

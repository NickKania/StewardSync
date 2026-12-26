import { action, internalAction, internalQuery, type ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { NicknameSyncResult } from "./lib/discordNicknames";
import { parseSimGridDriversCsv } from "./lib/simgridCsv";
import { requireSessionActor } from "./lib/userSessions";
import { UserFacingError } from "./lib/errors";
import { requireRole } from "./lib/auth";

interface ImportOrUpdateDriverResult {
  action: "created" | "updated";
  driverId: Id<"drivers">;
}

type DriverImportResult = {
  success: true;
  imported: number;
  markedInactive: number;
  nicknameSync: NicknameSyncResult;
  results: Array<ImportOrUpdateDriverResult & { name: string }>;
} | { success: false; error: string };

// Helper function to avoid circular type inference in Convex
async function runImportOrUpdateDriver(
  ctx: ActionCtx,
  args: {
    championshipId: Id<"series">;
    driverNumber?: number;
    driverName: string;
    username?: string;
    steamId?: string;
    driverClassName?: string;
  },
): Promise<ImportOrUpdateDriverResult> {
  return ctx.runMutation(internal.drivers.importOrUpdateDriver, args);
}

const driverImportArgs = {
  championshipId: v.id("series"),
  simgridChampionshipId: v.string(),
};

export const authorizeSimGridImport = internalQuery({
  args: { currentUserId: v.id("users"), sessionToken: v.string() },
  handler: async (ctx, { currentUserId, sessionToken }) => {
    const actor = await requireSessionActor(ctx, sessionToken);
    if (actor.userId !== currentUserId) throw new UserFacingError("Unauthorized");
    await requireRole(ctx, currentUserId, ["event_manager", "league_manager"]);
  },
});

export const importDriversFromSimGrid = action({
  args: { currentUserId: v.id("users"), sessionToken: v.string(), ...driverImportArgs },
  handler: async (ctx, { currentUserId, sessionToken, ...args }): Promise<DriverImportResult> => {
    await ctx.runQuery(internal.actions.authorizeSimGridImport, { currentUserId, sessionToken });
    return ctx.runAction(internal.actions.runDriverImport, { ...args, changedByUserId: currentUserId });
  },
});

export const runDriverImport = internalAction({
  args: { ...driverImportArgs, changedByUserId: v.optional(v.id("users")) },
  handler: async (ctx, args): Promise<DriverImportResult> => {
    const apiKey = process.env["SIMGRID_API_KEY"];
    if (!apiKey) {
      throw new Error("SIMGRID_API_KEY environment variable not configured");
    }

    const url = `https://www.thesimgrid.com/api/v1/championships/${args.simgridChampionshipId}/entrylist?format=csv`;
    
    try {
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      });
      
      if (!response.ok) {
        throw new Error(`Failed to fetch drivers: ${response.statusText}`);
      }
      
      const csvText = await response.text();
      const simgridDrivers = parseSimGridDriversCsv(csvText);

      const results: Array<ImportOrUpdateDriverResult & { name: string }> = [];

      for (const simgridDriver of simgridDrivers) {
        const carNumber = simgridDriver.carNumber?.trim()
          ? Number(simgridDriver.carNumber)
          : undefined;

        const result = await runImportOrUpdateDriver(ctx, {
          championshipId: args.championshipId,
          ...(carNumber === undefined ? {} : { driverNumber: carNumber }),
          driverName: simgridDriver.realName,
          username: simgridDriver.username,
          steamId: simgridDriver.steam64Id || undefined,
          driverClassName: simgridDriver.carClass || undefined,
        });
        
        results.push({
          action: result.action,
          driverId: result.driverId,
          name: simgridDriver.username,
        });
      }

      const inactiveResult = await ctx.runMutation(internal.drivers.markInactiveDrivers, {
        championshipId: args.championshipId,
        activeDriverIds: results.map((result) => result.driverId),
      });

      // Check nicknames after the complete roster has been updated. Discord
      // failures must not turn an already-completed roster import into a failure.
      let nicknameSync: NicknameSyncResult;
      try {
        nicknameSync = await ctx.runAction(internal.driverNicknameDiscord.syncForSeries, {
          championshipId: args.championshipId,
          ...(args.changedByUserId ? { changedByUserId: args.changedByUserId } : {}),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error("Discord nickname sync could not run:", error);
        nicknameSync = {
          updated: 0, unchanged: 0, skipped: 0, failed: 1,
          errors: [`Discord nickname sync could not run: ${message}`],
        };
      }

      return {
        success: true,
        imported: results.length,
        markedInactive: inactiveResult.markedInactive,
        nicknameSync,
        results,
      };
    } catch (error) {
      console.error('Error importing drivers from SimGrid:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  },
});

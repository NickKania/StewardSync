import { action, internalAction, internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { parseSimGridDriversCsv } from "./lib/simgridCsv";
import { requireSessionActor } from "./lib/userSessions";
import { UserFacingError } from "./lib/errors";
import { requireRole } from "./lib/auth";

interface ImportOrUpdateDriverResult {
  action: "created" | "updated";
  driverId: Id<"drivers">;
}

// Helper function to avoid circular type inference in Convex
async function runImportOrUpdateDriver(
  ctx: any,
  args: {
    championshipId: Id<"series">;
    driverNumber?: number;
    driverName: string;
    username?: string;
    steamId?: string;
    driverClassName?: string;
  },
): Promise<ImportOrUpdateDriverResult> {
  // @ts-ignore - Circular type inference in Convex API
  return ctx.runMutation(internal.drivers.importOrUpdateDriver, args);
}

const driverImportArgs = {
  championshipId: v.id("series"),
  simgridChampionshipId: v.string(),
};

function validateChampionshipId(id: string): void {
  if (!/^\d+$/.test(id)) {
    throw new UserFacingError("SimGrid championship ID must contain only digits");
  }
}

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
    validateChampionshipId(args.simgridChampionshipId);
    return ctx.runAction(internal.actions.runDriverImport, args);
  },
});

type DriverImportResult =
  | {
      success: true;
      imported: number;
      markedInactive: number;
      results: Array<{ action: string; driverId: Id<"drivers">; name: string }>;
    }
  | { success: false; error: string };

export const runDriverImport = internalAction({
  args: driverImportArgs,
  handler: async (ctx: any, args): Promise<DriverImportResult> => {
    validateChampionshipId(args.simgridChampionshipId);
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

      const results: Array<{
        action: string;
        driverId: Id<"drivers">;
        name: string;
      }> = [];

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

      const inactiveResult: any = await ctx.runMutation(internal.drivers.markInactiveDrivers, {
        championshipId: args.championshipId,
        activeDriverIds: results.map((result) => result.driverId),
      });

      return {
        success: true,
        imported: results.length,
        markedInactive: inactiveResult.markedInactive,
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

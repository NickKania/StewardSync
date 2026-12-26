import { internalMutation } from "./_generated/server";
import { protectedMutation, protectedQuery } from "./lib/protected";
import type { Doc, Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { getOrCreateDriverClass } from "./driverClasses";
import { UserFacingError } from "./lib/errors";
import { hasMinimumRole, requireRole } from "./lib/auth";
import { formatDriverName, getDriverDisplayName } from "./lib/formatting";
import {
  getEffectiveLicensePoints,
  getSeriesLicensePointTotals,
} from "./lib/penalties";

const publicDriver = (driver: Doc<"drivers">, includePrivate = false) => ({
  _id: driver._id,
  driverNumber: driver.driverNumber,
  driverName: driver.driverName,
  officialName: driver.officialName,
  username: driver.username,
  externalId: includePrivate ? driver.externalId : undefined,
  driverClassId: driver.driverClassId,
  championshipId: driver.championshipId,
  userId: driver.userId,
  isActive: driver.isActive,
  createdAt: driver.createdAt,
  ...(includePrivate ? { steamId: driver.steamId, note: driver.note } : {}),
});

const summarizeReportsAgainst = (reports: Doc<"reports">[]) => ({
  reportsAgainstCount: reports.length,
  pendingReports: reports.filter((r) => r.status === "pending").length,
  finalizedReports: reports.filter((r) => r.status === "finalized").length,
});

const getReportsAgainstDriver = async (ctx: any, driverId: any) => {
  const reportsByAtFaultDriver = await ctx.db
    .query("reports")
    .withIndex("by_at_fault_driver", (q: any) =>
      q.eq("atFaultDriverId", driverId),
    )
    .collect();

  const legacyReportsByReportedDriver = await ctx.db
    .query("reports")
    .withIndex("by_reported_driver", (q: any) =>
      q.eq("reportedDriverId", driverId),
    )
    .collect();

  const reportsById = new Map<string, any>();
  for (const report of reportsByAtFaultDriver) {
    reportsById.set(report._id.toString(), report);
  }
  for (const report of legacyReportsByReportedDriver) {
    if (!report.atFaultDriverId) {
      reportsById.set(report._id.toString(), report);
    }
  }

  return Array.from(reportsById.values());
};

const calculateDriverLicensePoints = async (
  ctx: any,
  driver: { _id: any; championshipId?: any },
): Promise<number> => {
  // Prefer series-wide aggregation when the driver belongs to a series so
  // totals stay consistent with getSeriesLicensePointTotals / recalculate.
  if (driver.championshipId) {
    const pointTotals = await getSeriesLicensePointTotals(
      ctx,
      driver.championshipId,
    );
    return pointTotals.get(driver._id.toString()) ?? 0;
  }

  const reports = await getReportsAgainstDriver(ctx, driver._id);

  let total = 0;

  for (const report of reports) {
    if (report.status !== "finalized" || report.isNoDriverAtFault) {
      continue;
    }

    const event = await ctx.db.get(report.eventId);
    if (!event) {
      continue;
    }

    const penalty = report.appliedPenalty
      ? await ctx.db.get(report.appliedPenalty as any)
      : null;
    total += getEffectiveLicensePoints(penalty as any, report.isSelfReport);
  }

  return total;
};

export const list = protectedQuery({
  args: {},
  handler: async (ctx) => {
    const drivers = hasMinimumRole(ctx.actor.role, "steward")
      ? await ctx.db.query("drivers").collect()
      : await ctx.db.query("drivers").withIndex("by_user_id", q => q.eq("userId", ctx.actor.userId)).collect();
    return drivers.map((driver) => ({
      _id: driver._id,
      driverNumber: driver.driverNumber,
      driverName: driver.driverName,
      officialName: driver.officialName,
      username: driver.username,
      driverClassId: driver.driverClassId,
      championshipId: driver.championshipId,
      userId: driver.userId,
      isActive: driver.isActive,
      createdAt: driver.createdAt,
    }));
  },
});

export const listDashboardLinks = protectedQuery({
  args: {},
  handler: async (ctx) => {
    const drivers = await ctx.db
      .query("drivers")
      .withIndex("by_user_id", (q) => q.eq("userId", ctx.actor.userId))
      .collect();

    return drivers.map(({ _id, championshipId }) => ({ _id, championshipId }));
  },
});

export const getById = protectedQuery({
  args: { driverId: v.id("drivers") },
  handler: async (ctx, args) => {
    const driver = await ctx.db.get(args.driverId);
    if (!driver) return null;
    if (driver.userId !== ctx.actor.userId && !hasMinimumRole(ctx.actor.role, "steward")) {
      throw new UserFacingError("Unauthorized");
    }

    // Check if driver is linked to a user
    let linkedUser = null;
    if (driver.userId) {
      const user = await ctx.db.get(driver.userId);
      if (user) {
        linkedUser = {
          _id: user._id,
          name: user.name,
          officialName: user.officialName,
        };
      }
    }

    return {
      ...publicDriver(driver, hasMinimumRole(ctx.actor.role, "steward")),
      // Live calculation: stored field is initialized to 0 and can be stale.
      accumulatedLicensePoints: await calculateDriverLicensePoints(
        ctx,
        driver,
      ),
      displayName: getDriverDisplayName(
        driver,
        linkedUser ? { officialName: linkedUser.officialName } : undefined,
      ),
    };
  },
});

export const getByIdWithUser = protectedQuery({
  args: { driverId: v.id("drivers") },
  handler: async (ctx, args) => {
    const driver = await ctx.db.get(args.driverId);
    if (!driver) return null;
    if (driver.userId !== ctx.actor.userId && !hasMinimumRole(ctx.actor.role, "steward")) {
      throw new UserFacingError("Unauthorized");
    }

    let linkedUser = null;
    if (driver.userId) {
      const user = await ctx.db.get(driver.userId);
      if (user) {
        linkedUser = {
          _id: user._id,
          name: user.name,
          officialName: user.officialName,
        };
      }
    }

    let series = null;
    if (driver.championshipId) {
      series = await ctx.db.get(driver.championshipId);
    }

    let driverClassData = null;
    if (driver.driverClassId) {
      driverClassData = await ctx.db.get(driver.driverClassId);
    }

    return {
      ...publicDriver(driver, hasMinimumRole(ctx.actor.role, "steward")),
      // Live calculation: stored field is initialized to 0 and can be stale.
      accumulatedLicensePoints: await calculateDriverLicensePoints(
        ctx,
        driver,
      ),
      linkedUser,
      seriesId: series?._id ?? null,
      seriesName: series?.name ?? "No Series",
      displayName: getDriverDisplayName(
        driver,
        linkedUser ? { officialName: linkedUser.officialName } : undefined,
      ),
      driverClassName: driverClassData?.displayName ?? null,
      driverClass: driverClassData
        ? {
            _id: driverClassData._id,
            className: driverClassData.className,
            displayName: driverClassData.displayName,
          }
        : null,
      ...(hasMinimumRole(ctx.actor.role, "steward") ? { note: driver.note } : {}),
    };
  },
});

export const getByNumber = protectedQuery({
  args: { driverNumber: v.number() },
  handler: async (ctx, args) => {
    if (!hasMinimumRole(ctx.actor.role, "steward")) throw new UserFacingError("Unauthorized");
    const driver = await ctx.db
      .query("drivers")
      .withIndex("by_number", (q) => q.eq("driverNumber", args.driverNumber))
      .first();
    return driver ? publicDriver(driver, hasMinimumRole(ctx.actor.role, "steward")) : null;
  },
});

export const getBySteamId = protectedQuery({
  args: { steamId: v.string() },
  handler: async (ctx, args) => {
    if (!hasMinimumRole(ctx.actor.role, "steward")) throw new UserFacingError("Unauthorized");
    return await ctx.db
      .query("drivers")
      .withIndex("by_steam_id", (q) => q.eq("steamId", args.steamId))
      .first()
      .then((driver) => driver ? publicDriver(driver, true) : null);
  },
});

export const getByUsername = protectedQuery({
  args: { username: v.string() },
  handler: async (ctx, args) => {
    if (!hasMinimumRole(ctx.actor.role, "steward")) throw new UserFacingError("Unauthorized");
    const driver = await ctx.db
      .query("drivers")
      .withIndex("by_username", (q) => q.eq("username", args.username))
      .first();
    return driver ? publicDriver(driver, hasMinimumRole(ctx.actor.role, "steward")) : null;
  },
});

export const getByChampionship = protectedQuery({
  args: { championshipId: v.id("series") },
  handler: async (ctx, args) => {
    const staff = hasMinimumRole(ctx.actor.role, "steward");
    const drivers = await ctx.db
      .query("drivers")
      .withIndex("by_championship", (q) =>
        q.eq("championshipId", args.championshipId),
      )
      .collect();

    // Live series totals — stored accumulatedLicensePoints is often stale (0).
    const pointTotals = await getSeriesLicensePointTotals(
      ctx,
      args.championshipId,
    );

    // Enrich with display names and driver class data
    const enrichedDrivers = await Promise.all(
      drivers.map(async (driver) => {
        let linkedUser: {
          _id: typeof driver.userId;
          name: string;
          officialName?: string;
        } | null = null;

        if (driver.userId && (staff || ctx.actor.userId === driver.userId)) {
          const user = await ctx.db.get(driver.userId);
          if (user) {
            linkedUser = {
              _id: user._id,
              name: user.name,
              officialName: user.officialName,
            };
          }
        }

        let driverClassData = null;
        if (driver.driverClassId) {
          driverClassData = await ctx.db.get(driver.driverClassId);
        }

        return {
          ...publicDriver(driver, staff),
          username: staff ? driver.username : undefined,
          userId: staff || driver.userId === ctx.actor.userId ? driver.userId : undefined,
          accumulatedLicensePoints:
            pointTotals.get(driver._id.toString()) ?? 0,
          linkedUser,
          displayName: getDriverDisplayName(
            driver,
            linkedUser?.officialName
              ? { officialName: linkedUser.officialName }
              : undefined,
          ),
          driverClass: driverClassData
            ? {
                _id: driverClassData._id,
                className: driverClassData.className,
                displayName: driverClassData.displayName,
              }
            : null,
        };
      }),
    );

    return enrichedDrivers;
  },
});

export const getPenaltyHistory = protectedQuery({
  args: {
    driverId: v.id("drivers"),
    championshipId: v.optional(v.id("series")),
  },
  handler: async (ctx, args) => {
    const driver = await ctx.db.get(args.driverId);
    if (!driver) return [];
    if (driver.userId !== ctx.actor.userId && !hasMinimumRole(ctx.actor.role, "steward")) {
      throw new UserFacingError("Unauthorized");
    }
    const reports = await getReportsAgainstDriver(ctx, args.driverId);

    const finalizedReports = reports.filter((report) => {
      if (report.status !== "finalized") return false;
      if (report.isNoDriverAtFault) return false;
      if (report.atFaultDriverId)
        return report.atFaultDriverId === args.driverId;
      return report.reportedDriverId === args.driverId;
    });

    const rows = await Promise.all(
      finalizedReports.map(async (report) => {
        const [event, race, appliedPenalty] = await Promise.all([
          ctx.db.get(report.eventId),
          ctx.db.get(report.raceId),
          report.appliedPenalty
            ? ctx.db.get(report.appliedPenalty as any)
            : null,
        ]);

        const eventData = event as any;
        const raceData = race as any;

        if (!eventData) return null;
        if (
          args.championshipId &&
          eventData.seriesId !== args.championshipId
        )
          return null;

        return {
          reportId: report._id,
          reportNumber: report.reportId ?? null,
          eventId: eventData._id,
          eventName: eventData.trackName,
          eventNumber: eventData.eventNumber,
          raceNumber: raceData?.raceNumber ?? null,
          sessionName:
            raceData?.sessionName?.trim() ||
            (typeof raceData?.raceNumber === "number"
              ? `Race ${raceData.raceNumber}`
              : "Session"),
          seriesId: eventData.seriesId,
          penaltyId: report.appliedPenalty ?? null,
          penaltyName: (appliedPenalty as any)?.name ?? null,
          licensePoints: getEffectiveLicensePoints(
            appliedPenalty as any,
            report.isSelfReport,
          ),
          finalizedAt:
            report.finalizedAt ?? report.updatedAt ?? report.createdAt,
        };
      }),
    );

    return rows
      .filter((row) => row !== null)
      .sort((a, b) => b!.finalizedAt - a!.finalizedAt);
  },
});

export const getUserProfile = protectedQuery({
  args: { userId: v.id("users"), currentUserId: v.optional(v.id("users")) },
  handler: async (ctx, args) => {
    if (args.userId !== ctx.actor.userId && !hasMinimumRole(ctx.actor.role, "steward")) {
      throw new UserFacingError("Unauthorized");
    }
    const user = await ctx.db.get(args.userId);
    if (!user) return null;
    const canViewNotes = hasMinimumRole(ctx.actor.role, "steward");

    const seriesRecency = new Map<string, number>();
    const [drivers, reportsFiled] = await Promise.all([
      ctx.db
        .query("drivers")
        .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
        .collect(),
      ctx.db
        .query("reports")
        .withIndex("by_reporting_user", (q) =>
          q.eq("reportingUserId", args.userId),
        )
        .collect(),
    ]);

    const reportsAgainstById = new Map<string, Doc<"reports">>();
    const profiles = await Promise.all(
      drivers.map(async (driver) => {
        const [series, driverClass, reportsAgainst] = await Promise.all([
          driver.championshipId
            ? ctx.db.get(driver.championshipId)
            : Promise.resolve(null),
          driver.driverClassId
            ? ctx.db.get(driver.driverClassId)
            : Promise.resolve(null),
          getReportsAgainstDriver(ctx, driver._id),
        ]);

        for (const report of reportsAgainst) {
          reportsAgainstById.set(report._id.toString(), report);
        }

        const seriesId = driver.championshipId;
        if (seriesId) {
          const events = await ctx.db
            .query("events")
            .withIndex("by_series", (q) => q.eq("seriesId", seriesId))
            .collect();
          const lastEventDate =
            events.reduce(
              (latest, evt) => Math.max(latest, evt.eventDate),
              0,
            ) || 0;
          seriesRecency.set(seriesId.toString(), lastEventDate);
        }

        const penaltyHistoryRows = await Promise.all(
          reportsAgainst
            .filter((report) => {
              if (report.status !== "finalized") return false;
              // Match getSeriesLicensePointTotals / calculateDriverLicensePoints
              if (report.isNoDriverAtFault) return false;
              if (report.atFaultDriverId)
                return report.atFaultDriverId === driver._id;
              return report.reportedDriverId === driver._id;
            })
            .map(async (report) => {
              const [event, race, penalty] = await Promise.all([
                ctx.db.get(report.eventId),
                ctx.db.get(report.raceId),
                report.appliedPenalty
                  ? ctx.db.get(report.appliedPenalty as any)
                  : null,
              ]);

              const eventData = event as any;
              const raceData = race as any;

              if (!eventData) return null;
              if (seriesId && eventData.seriesId !== seriesId) return null;

              return {
                reportId: report._id,
                reportNumber: report.reportId ?? null,
                eventName: eventData.trackName,
                eventNumber: eventData.eventNumber,
                raceNumber: raceData?.raceNumber ?? null,
                sessionName:
                  raceData?.sessionName?.trim() ||
                  (typeof raceData?.raceNumber === "number"
                    ? `Race ${raceData.raceNumber}`
                    : "Session"),
                penaltyName: (penalty as any)?.name ?? null,
                licensePoints: getEffectiveLicensePoints(
                  penalty as any,
                  report.isSelfReport,
                ),
                finalizedAt:
                  report.finalizedAt ?? report.updatedAt ?? report.createdAt,
              };
            }),
        );

        const penaltyHistory = penaltyHistoryRows
          .filter((row) => row !== null)
          .sort((a, b) => b!.finalizedAt - a!.finalizedAt);
        // Always derive the total from the same penalty rows shown in history.
        // Preferring driver.accumulatedLicensePoints is unsafe: create/import
        // initialize it to 0, and a stale 0 would hide the real total forever
        // under nullish coalescing (0 is not nullish).
        const calculatedLicensePoints = penaltyHistory.reduce(
          (sum, row) => sum + (row?.licensePoints ?? 0),
          0,
        );

        return {
          driverId: driver._id,
          seriesId: series?._id ?? null,
          seriesName: series?.name ?? "No Series",
          seriesLastEventDate: series
            ? (seriesRecency.get(series._id.toString()) ?? 0)
            : 0,
          driverNumber: driver.driverNumber,
          driverName: driver.driverName,
          displayName: getDriverDisplayName(
            driver,
            user.officialName ? { officialName: user.officialName } : undefined,
          ),
          isActive: driver.isActive ?? true,
          ...(hasMinimumRole(ctx.actor.role, "steward") ? { steamId: driver.steamId } : {}),
          driverClassId: driver.driverClassId ?? null,
          driverClassName: driverClass?.displayName ?? null,
          accumulatedLicensePoints: calculatedLicensePoints,
          ...summarizeReportsAgainst(reportsAgainst),
          note: canViewNotes ? driver.note : undefined,
          penalties: penaltyHistory,
        };
      }),
    );

    const stats = {
      reportsFiledCount: reportsFiled.length,
      ...summarizeReportsAgainst(Array.from(reportsAgainstById.values())),
    };

    return {
      user: {
        _id: user._id,
        name: user.name,
        officialName: user.officialName,
        discordUsername: user.discordUsername,
        note: canViewNotes ? user.note : undefined,
      },
      stats,
      profiles: profiles.sort((a, b) => {
        if (a.seriesLastEventDate !== b.seriesLastEventDate) {
          return b.seriesLastEventDate - a.seriesLastEventDate;
        }
        return a.seriesName.localeCompare(b.seriesName);
      }),
    };
  },
});

export const create = protectedMutation("currentUserId")({
  args: {
    currentUserId: v.id("users"),
    driverNumber: v.optional(v.number()),
    driverName: v.string(),
    username: v.optional(v.string()),
    externalId: v.optional(v.string()),
    driverClassId: v.id("driverClasses"),
    steamId: v.optional(v.string()),
    championshipId: v.optional(v.id("series")),
  },
  handler: async (ctx, args) => {
    const { currentUserId, ...driver } = args;
    await requireRole(ctx, currentUserId, ["event_manager", "league_manager"]);
    if (args.driverNumber !== undefined) {
      const existing = await ctx.db
        .query("drivers")
        .withIndex("by_number", (q) => q.eq("driverNumber", args.driverNumber))
        .first();

      if (existing) {
        throw new UserFacingError(
          `Driver with number ${args.driverNumber} already exists`,
        );
      }
    }

    // Auto-generate officialName using "F. Name" format
    const officialName = formatDriverName(args.driverName);

    const driverId = await ctx.db.insert("drivers", {
      ...driver,
      officialName,
      accumulatedLicensePoints: 0,
      isActive: true,
      createdAt: Date.now(),
    });

    return driverId;
  },
});

export const update = protectedMutation("currentUserId")({
  args: {
    currentUserId: v.id("users"),
    driverId: v.id("drivers"),
    driverNumber: v.optional(v.number()),
    driverName: v.optional(v.string()),
    officialName: v.optional(v.string()),
    username: v.optional(v.string()),
    externalId: v.optional(v.string()),
    driverClassId: v.optional(v.id("driverClasses")),
    steamId: v.optional(v.string()),
    championshipId: v.optional(v.id("series")),
  },
  handler: async (ctx, args) => {
    const { currentUserId, driverId, ...updates } = args;
    await requireRole(ctx, currentUserId, ["event_manager", "league_manager"]);

    // If updating driver number, check it's not taken
    if (updates.driverNumber !== undefined) {
      const existing = await ctx.db
        .query("drivers")
        .withIndex("by_number", (q) =>
          q.eq("driverNumber", updates.driverNumber!),
        )
        .first();

      if (existing && existing._id !== driverId) {
        throw new Error(
          `Driver with number ${updates.driverNumber} already exists`,
        );
      }
    }

    // If updating driverName, also regenerate officialName
    if (updates.driverName !== undefined) {
      updates.officialName = formatDriverName(updates.driverName);
    }

    // Remove undefined values
    const cleanUpdates = Object.fromEntries(
      Object.entries(updates).filter(([_, v]) => v !== undefined),
    );

    await ctx.db.patch(driverId, cleanUpdates);
    return driverId;
  },
});

export const updateOfficialName = protectedMutation("userId")({
  args: {
    driverId: v.id("drivers"),
    officialName: v.string(),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    await requireRole(ctx, args.userId, ["event_manager", "league_manager"]);

    // Check if driver exists
    const driver = await ctx.db.get(args.driverId);
    if (!driver) {
      throw new UserFacingError("Driver not found");
    }

    // Update the official name
    await ctx.db.patch(args.driverId, {
      officialName: args.officialName,
    });

    return args.driverId;
  },
});

export const getDriverClassesBySeries = protectedQuery({
  args: { seriesId: v.id("series") },
  handler: async (ctx, args) => {
    const driverClasses = await ctx.db
      .query("driverClasses")
      .withIndex("by_series", (q) => q.eq("seriesId", args.seriesId))
      .collect();

    return driverClasses.sort((a, b) => a.className.localeCompare(b.className));
  },
});

export const getDriverStats = protectedQuery({
  args: { driverId: v.id("drivers") },
  handler: async (ctx, args) => {
    const driver = await ctx.db.get(args.driverId);
    if (!driver) return null;
    if (driver.userId !== ctx.actor.userId && !hasMinimumRole(ctx.actor.role, "steward")) {
      throw new UserFacingError("Unauthorized");
    }

    const reportsFiledAgainst = await getReportsAgainstDriver(
      ctx,
      args.driverId,
    );

    let reportsFiled = [];
    if (driver?.userId) {
      reportsFiled = await ctx.db
        .query("reports")
        .withIndex("by_reporting_user", (q) =>
          q.eq("reportingUserId", driver.userId),
        )
        .collect();
    }

    return {
      reportsFiledCount: reportsFiled.length,
      ...summarizeReportsAgainst(reportsFiledAgainst),
      // Live calculation: stored field is initialized to 0 and can be stale.
      accumulatedLicensePoints: await calculateDriverLicensePoints(
        ctx,
        driver,
      ),
      isActive: driver.isActive ?? true,
    };
  },
});

export const importOrUpdateDriver = internalMutation({
  args: {
    championshipId: v.id("series"),
    driverNumber: v.optional(v.number()),
    driverName: v.string(),
    username: v.optional(v.string()),
    steamId: v.optional(v.string()),
    driverClassId: v.optional(v.id("driverClasses")),
    driverClassName: v.optional(v.string()),
  },
  handler: async (ctx, input) => {
    const args = { ...input };
    if (args.driverClassName) {
      const { driverClassId } = await getOrCreateDriverClass(ctx, {
        seriesId: args.championshipId,
        className: args.driverClassName,
      });
      args.driverClassId = driverClassId;
    }

    const candidates = new Map<Id<"drivers">, Doc<"drivers">>();

    if (args.steamId) {
      const steamMatches = await ctx.db
        .query("drivers")
        .withIndex("by_steam_id", (q) => q.eq("steamId", args.steamId))
        .collect();
      for (const driver of steamMatches) candidates.set(driver._id, driver);
    }

    if (args.username) {
      const usernameMatches = await ctx.db
        .query("drivers")
        .withIndex("by_username", (q) => q.eq("username", args.username))
        .collect();
      for (const driver of usernameMatches) candidates.set(driver._id, driver);
    }

    if (args.driverNumber !== undefined) {
      const numberMatches = await ctx.db
        .query("drivers")
        .withIndex("by_number", (q) => q.eq("driverNumber", args.driverNumber))
        .collect();
      for (const driver of numberMatches) candidates.set(driver._id, driver);
    }

    // Reused car numbers and handles cannot move an existing account link.
    const existing = Array.from(candidates.values()).filter(driver => {
      if (driver.steamId && args.steamId) return driver.steamId === args.steamId;
      if (!driver.userId) return true;
      return !driver.steamId && !args.steamId && !!driver.username &&
        driver.username === args.username && driver.driverName === args.driverName;
    });

    const driverInThisChampionship = existing.find(
      (driver) => driver.championshipId === args.championshipId,
    );

    const officialName = formatDriverName(args.driverName);
    const importedNumber =
      args.driverNumber === undefined ? {} : { driverNumber: args.driverNumber };

    if (driverInThisChampionship) {
      await ctx.db.patch(driverInThisChampionship._id, {
        ...importedNumber,
        driverName: args.driverName,
        officialName,
        username: args.username,
        steamId: args.steamId,
        driverClassId: args.driverClassId,
        isActive: true,
      });

      return { action: "updated" as const, driverId: driverInThisChampionship._id };
    }

    const unassignedDriver = existing.find(
      (driver) => driver.championshipId === undefined,
    );

    if (unassignedDriver) {
      await ctx.db.patch(unassignedDriver._id, {
        ...importedNumber,
        driverName: args.driverName,
        officialName,
        username: args.username,
        steamId: args.steamId,
        championshipId: args.championshipId,
        driverClassId: args.driverClassId,
        isActive: true,
      });

      return { action: "updated" as const, driverId: unassignedDriver._id };
    }

    const driverId = await ctx.db.insert("drivers", {
      ...importedNumber,
      driverName: args.driverName,
      officialName,
      username: args.username,
      steamId: args.steamId,
      championshipId: args.championshipId,
      driverClassId: args.driverClassId,
      accumulatedLicensePoints: 0,
      isActive: true,
      createdAt: Date.now(),
    });

    return { action: "created" as const, driverId };
  },
});

export const markInactiveDrivers = internalMutation({
  args: {
    championshipId: v.id("series"),
    activeDriverIds: v.array(v.id("drivers")),
  },
  handler: async (ctx, args) => {
    const allDrivers = await ctx.db
      .query("drivers")
      .withIndex("by_championship", (q) =>
        q.eq("championshipId", args.championshipId),
      )
      .collect();

    let markedInactive = 0;

    for (const driver of allDrivers) {
      if (
        !args.activeDriverIds.includes(driver._id) &&
        driver.isActive !== false
      ) {
        await ctx.db.patch(driver._id, { isActive: false });
        markedInactive++;
      }
    }

    return { markedInactive };
  },
});

export const updateDriverLicensePoints = protectedMutation("userId")({
  args: {
    driverId: v.id("drivers"),
    newPoints: v.number(),
    userId: v.id("users"),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const driver = await ctx.db.get(args.driverId);
    if (!driver) throw new UserFacingError("Driver not found");

    const user = await ctx.db.get(args.userId);
    if (!user) throw new UserFacingError("User not found");

    const role = await ctx.db.get(user.roleId);
    if (!role) throw new UserFacingError("User role not found");

    if (!["event_manager", "league_manager"].includes(role.name)) {
      throw new UserFacingError("Unauthorized to update license points");
    }

    await ctx.db.patch(args.driverId, {
      accumulatedLicensePoints: args.newPoints,
    });

    await ctx.db.insert("changeHistory", {
      tableName: "drivers",
      documentId: args.driverId.toString(),
      fieldName: "accumulatedLicensePoints",
      fromValue: driver.accumulatedLicensePoints?.toString(),
      toValue: args.newPoints.toString(),
      changedByUserId: args.userId,
      source: "manual",
      changedAt: Date.now(),
    });

    return args.driverId;
  },
});

export const updateDriverClass = protectedMutation("userId")({
  args: {
    driverId: v.id("drivers"),
    newDriverClassId: v.id("driverClasses"),
    userId: v.id("users"),
    adjustLicensePoints: v.optional(v.boolean()),
    newLicensePoints: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireRole(ctx, args.userId, ["event_manager", "league_manager"]);

    const driver = await ctx.db.get(args.driverId);
    if (!driver) throw new UserFacingError("Driver not found");

    const updates: any = {
      driverClassId: args.newDriverClassId,
    };

    if (args.adjustLicensePoints) {
      updates.accumulatedLicensePoints = args.newLicensePoints ?? 0;
    }

    await ctx.db.patch(args.driverId, updates);

    await ctx.db.insert("changeHistory", {
      tableName: "drivers",
      documentId: args.driverId.toString(),
      fieldName: "driverClassId",
      fromValue: driver.driverClassId?.toString(),
      toValue: args.newDriverClassId.toString(),
      changedByUserId: args.userId,
      source: "manual",
      changedAt: Date.now(),
    });

    if (args.adjustLicensePoints && args.newLicensePoints !== undefined) {
      await ctx.db.insert("changeHistory", {
        tableName: "drivers",
        documentId: args.driverId.toString(),
        fieldName: "accumulatedLicensePoints",
        fromValue: driver.accumulatedLicensePoints?.toString(),
        toValue: args.newLicensePoints.toString(),
        changedByUserId: args.userId,
        source: "manual",
        changedAt: Date.now(),
      });
    }

    return args.driverId;
  },
});

export const updateUserAssociation = protectedMutation("userId")({
  args: {
    driverId: v.id("drivers"),
    newUserId: v.optional(v.id("users")),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    await requireRole(ctx, args.userId, ["event_manager", "league_manager"]);

    const driver = await ctx.db.get(args.driverId);
    if (!driver) throw new UserFacingError("Driver not found");

    if (driver.steamId && driver.userId) {
      const oldMapping = await ctx.db
        .query("steamUserMappings")
        .withIndex("by_steam_id", (q) => q.eq("steamId", driver.steamId!))
        .first();

      if (oldMapping) {
        await ctx.db.delete(oldMapping._id);
      }
    }

    if (driver.steamId && args.newUserId) {
      await ctx.db.insert("steamUserMappings", {
        steamId: driver.steamId,
        userId: args.newUserId,
        isBanned: false,
        createdAt: Date.now(),
      });
    }

    await ctx.db.patch(args.driverId, {
      userId: args.newUserId ?? undefined,
    });

    return args.driverId;
  },
});

export const updateNote = protectedMutation("currentUserId")({
  args: {
    driverId: v.id("drivers"),
    note: v.string(),
    currentUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const { driverId, note, currentUserId } = args;

    // Verify current user is steward or higher
    await requireRole(ctx, currentUserId, ["steward"]);

    const trimmed = note.trim();
    await ctx.db.patch(driverId, {
      note: trimmed || undefined,
    });

    return driverId;
  },
});

export const listAggregatedByUser = protectedQuery({
  args: {},
  handler: async (ctx) => {
    if (!hasMinimumRole(ctx.actor.role, "steward")) {
      throw new UserFacingError("Unauthorized");
    }
    const users = await ctx.db.query("users").collect();

    const result = await Promise.all(
      users.map(async (user) => {
        const drivers = await ctx.db
          .query("drivers")
          .withIndex("by_user_id", (q) => q.eq("userId", user._id))
          .collect();

        if (drivers.length === 0) return null;

        const driversWithDetails = await Promise.all(
          drivers.map(async (driver) => {
            const series = driver.championshipId
              ? await ctx.db.get(driver.championshipId)
              : null;
            const driverClass = driver.driverClassId
              ? await ctx.db.get(driver.driverClassId)
              : null;

            return {
              _id: driver._id,
              driverNumber: driver.driverNumber,
              driverName: driver.driverName,
              officialName: driver.officialName,
              username: driver.username,
              driverClassId: driver.driverClassId,
              championshipId: driver.championshipId,
              userId: driver.userId,
              isActive: driver.isActive,
              seriesName: series?.name,
              seriesIsActive: series?.isActive ?? true,
              driverClassName: driverClass?.displayName,
            };
          }),
        );

        const sortedDrivers = driversWithDetails.sort((a, b) => {
          const aActive = a.seriesIsActive === true;
          const bActive = b.seriesIsActive === true;
          if (aActive !== bActive) return (bActive ? 1 : 0) - (aActive ? 1 : 0);
          return (a.seriesName || "").localeCompare(b.seriesName || "");
        });

        return {
          userId: user._id,
          userName: user.name,
          discordUsername: user.discordUsername,
          officialName: user.officialName,
          drivers: sortedDrivers,
        };
      }),
    );

    return result
      .filter((r) => r !== null)
      .sort((a, b) => a!.userName.localeCompare(b!.userName));
  },
});

export const getSeriesIdsForUser = protectedQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    if (args.userId !== ctx.actor.userId && !hasMinimumRole(ctx.actor.role, "steward")) {
      throw new UserFacingError("Unauthorized");
    }
    const drivers = await ctx.db
      .query("drivers")
      .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
      .collect();

    return drivers.filter((d) => d.championshipId).map((d) => d.championshipId);
  },
});

// Debug queries
export const getUserDriverLinks = protectedQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    if (args.userId !== ctx.actor.userId && !hasMinimumRole(ctx.actor.role, "steward")) {
      throw new UserFacingError("Unauthorized");
    }
    const drivers = await ctx.db
      .query("drivers")
      .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
      .collect();

    return drivers.map((driver) => ({
      driverId: driver._id,
      driverNumber: driver.driverNumber,
      driverName: driver.driverName,
      driverClassId: driver.driverClassId,
      username: driver.username,
      externalId: driver.externalId,
      steamId: driver.steamId,
      championshipId: driver.championshipId,
      userId: driver.userId,
    }));
  },
});

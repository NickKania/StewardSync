import { getPenalty, isStaff, publicDriver, publicUser, reportVisibility, requireStaff, visibleReport } from "./lib/reportAccess";
import { clearSelfReportEvidence, hasLinkedSelfReport, selfReportLinkChanges } from "./lib/selfReportEvidence";
import { cacheQueryDocuments } from "./lib/queryCache";
import { internalQuery, action, internalMutation } from "./_generated/server";
import { protectedQuery as query, protectedMutation } from "./lib/protected";
import { internal } from "./_generated/api";
import { requireCorrectionActor } from "./lib/discordAuth";
import { assertCorrectionActorAndTarget } from "./lib/testMode";
import type { Doc, Id } from "./_generated/dataModel";
import { v } from "convex/values";
import {
  checkUserDriverConflict,
  getReportingWindow,
  latestReviewForCurrentTarget,
} from "./lib/reports";
import { UserFacingError } from "./lib/errors";
import { Result, success, failure } from "./lib/result";
import { requireExactRole, requireRole } from "./lib/auth";
import { reportCounter } from "./reportCounter";
import { recordChanges, compareAndBuildChanges } from "./lib/audit";
import {
  getEffectiveLicensePoints,
  recalculateSeriesLicensePoints,
} from "./lib/penalties";
import {
  validateAtFaultDriverForReport,
  validateReportedDriverForReport,
} from "./lib/reportValidation";

const REPORT_AUDIT_FIELDS = [
  "isSelfReport",
  "isAdjusted",
  "adjustedReason",
  "appliedPenalty",
  "atFaultDriverId",
  "finalDecision",
  "isNoDriverAtFault",
] as const;

export const list = query({
  args: {
    status: v.optional(
      v.union(
        v.literal("pending"),
        v.literal("reviewed"),
        v.literal("finalized"),
        v.literal("rejected"),
      ),
    ),
    eventId: v.optional(v.id("events")),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const get = cacheQueryDocuments(ctx.db);
    const { eventId, status, limit } = args;
    const table = ctx.db.query("reports");
    const source = eventId && status
      ? table.withIndex("by_event_and_status", (q) =>
          q.eq("eventId", eventId).eq("status", status))
      : eventId
        ? table.withIndex("by_event", (q) => q.eq("eventId", eventId))
        : status
          ? table.withIndex("by_status", (q) => q.eq("status", status))
          : table;
    const ordered = source.order("desc");
    const canView = await reportVisibility(ctx);
    const count = limit && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
    const visibleReports = count && isStaff(ctx)
      ? await ordered.take(count)
      : (await ordered.collect()).filter(canView).slice(0, count);
    const populatedReports = await Promise.all(
      visibleReports.map(async (report) => {
        const reportingDriver = report.reportingDriverId
          ? await get(report.reportingDriverId)
          : null;
        const reportingUser = report.reportingUserId
          ? await get(report.reportingUserId)
          : null;
        const reportedDriver = report.reportedDriverId
          ? await get(report.reportedDriverId)
          : null;
        const event = report.eventId ? await get(report.eventId) : null;
        const race = report.raceId ? await get(report.raceId) : null;

        let atFaultDriver = report.atFaultDriverId
          ? await get(report.atFaultDriverId)
          : null;

        if (isStaff(ctx) && !report.isNoDriverAtFault && !atFaultDriver) {
          const reviews = await ctx.db
            .query("reviews")
            .withIndex("by_report", (q) => q.eq("reportId", report._id))
            .collect();
          const latestReview = latestReviewForCurrentTarget(reviews, report);
          if (latestReview?.atFaultDriverId) {
            atFaultDriver = await get(latestReview.atFaultDriverId);
          }
        }

        return {
          ...visibleReport(ctx, report),
          reportingDriver: publicDriver(reportingDriver, isStaff(ctx)),
          reportingUser: publicUser(reportingUser),
          reportedDriver: publicDriver(reportedDriver, isStaff(ctx)),
          atFaultDriver: publicDriver(atFaultDriver, isStaff(ctx)),
          event,
          race,
        };
      }),
    );

    return populatedReports;
  },
});

export const getById = query({
  args: { reportId: v.id("reports") },
  handler: async (ctx, args) => {
    const report = await ctx.db.get(args.reportId);
    if (!report) return null;
    const canView = await reportVisibility(ctx);
    if (!canView(report)) return null;

    const populateDriverWithClass = async (
      driverId: Id<"drivers"> | null | undefined,
    ) => {
      if (!driverId) return null;
      const driver = await ctx.db.get(driverId);
      if (!driver) return null;

      const driverClass = driver.driverClassId
        ? await ctx.db.get(driver.driverClassId)
        : null;

      return {
        ...publicDriver(driver, isStaff(ctx)),
        driverClass: driverClass?.displayName ?? null,
        driverClassObj: driverClass,
      };
    };

    const reportingDriver = report.reportingDriverId
      ? await ctx.db.get(report.reportingDriverId)
      : null;
    const reportingUser = report.reportingUserId
      ? await ctx.db.get(report.reportingUserId)
      : null;
    const finalizedByUser = isStaff(ctx) && report.finalizedBy
      ? await ctx.db.get(report.finalizedBy)
      : null;
    const editedByUser = isStaff(ctx) && report.editedBy
      ? await ctx.db.get(report.editedBy)
      : null;
    const reportedDriver = await populateDriverWithClass(
      report.reportedDriverId,
    );

    const reportReviews = isStaff(ctx) ? await ctx.db
      .query("reviews")
      .withIndex("by_report", (q) => q.eq("reportId", args.reportId))
      .collect() : [];

    let atFaultDriver = await populateDriverWithClass(report.atFaultDriverId);

    if (isStaff(ctx) && !report.isNoDriverAtFault && !atFaultDriver) {
      const latestReview = latestReviewForCurrentTarget(
        reportReviews,
        report,
      );
      if (latestReview?.atFaultDriverId) {
        atFaultDriver = await populateDriverWithClass(
          latestReview.atFaultDriverId,
        );
      }
    }

    const event = report.eventId ? await ctx.db.get(report.eventId) : null;
    const race = report.raceId ? await ctx.db.get(report.raceId) : null;

    let eventWithSeries: any = event;
    if (event) {
      const series = await ctx.db.get(event.seriesId);
      eventWithSeries = { ...event, series };
    }

    let appliedPenaltyObj = null;
    if (report.appliedPenalty) {
      appliedPenaltyObj = await getPenalty(ctx, report.appliedPenalty);
    }

    const reviewsWithUsers = await Promise.all(
      reportReviews.map(async (review) => {
        const [user, linkedReview] = await Promise.all([
          ctx.db.get(review.userId),
          review.linkedReviewId ? ctx.db.get(review.linkedReviewId) : null,
        ]);

        const linkedReviewWithReviewer = linkedReview
          ? {
              ...linkedReview,
              reviewer: linkedReview.userId
                ? publicUser(await ctx.db.get(linkedReview.userId))
                : null,
            }
          : null;

        let recommendedPenaltyObj = null;
        if (review.recommendedPenalty) {
          recommendedPenaltyObj = await getPenalty(ctx, review.recommendedPenalty);
        }

        return {
          ...review,
          reviewer: publicUser(user),
          atFaultDriver: await populateDriverWithClass(review.atFaultDriverId),
          recommendedPenaltyObj,
          secondSteward: linkedReviewWithReviewer?.reviewer ?? null,
          linkedReview: linkedReviewWithReviewer,
        };
      }),
    );

    return {
      ...visibleReport(ctx, report),
      reportingDriver: publicDriver(reportingDriver, isStaff(ctx)),
      reportingUser: publicUser(reportingUser),
      finalizedByUser: publicUser(finalizedByUser),
      editedByUser: publicUser(editedByUser),
      reportedDriver,
      atFaultDriver,
      event: eventWithSeries,
      race,
      appliedPenaltyObj,
      reviews: reviewsWithUsers,
    };
  },
});

export const getPendingForReview = query({
  args: {},
  handler: async (ctx) => {
    requireStaff(ctx);
    const get = cacheQueryDocuments(ctx.db);
    const reports = await ctx.db
      .query("reports")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .order("desc")
      .collect();

    const populatedReports = await Promise.all(
      reports.map(async (report) => {
        const reportingDriver = report.reportingDriverId
          ? await get(report.reportingDriverId)
          : null;
        const reportingUser = report.reportingUserId
          ? await get(report.reportingUserId)
          : null;
        const reportedDriver = report.reportedDriverId
          ? await get(report.reportedDriverId)
          : null;
        const event = report.eventId ? await get(report.eventId) : null;
        const race = report.raceId ? await get(report.raceId) : null;

        const reviews = await ctx.db
          .query("reviews")
          .withIndex("by_report", (q) => q.eq("reportId", report._id))
          .collect();

        const reviewCount = reviews.length;

        let atFaultDriver = report.atFaultDriverId
          ? await get(report.atFaultDriverId)
          : null;

        if (!atFaultDriver) {
          const latestReview = latestReviewForCurrentTarget(reviews, report);
          if (latestReview?.atFaultDriverId) {
            atFaultDriver = await get(latestReview.atFaultDriverId);
          }
        }

        return {
          ...visibleReport(ctx, report),
          reportingDriver: publicDriver(reportingDriver, isStaff(ctx)),
          reportingUser: publicUser(reportingUser),
          reportedDriver: publicDriver(reportedDriver, true),
          atFaultDriver: publicDriver(atFaultDriver, true),
          event,
          race,
          reviewCount,
        };
      }),
    );

    return populatedReports;
  },
});

export const getReadyForFinalization = query({
  args: {},
  handler: async (ctx) => {
    requireStaff(ctx);
    const get = cacheQueryDocuments(ctx.db);
    const populateDriverWithClass = async (
      driverId: Id<"drivers"> | null | undefined,
    ) => {
      if (!driverId) return null;
      const driver = await get(driverId);
      if (!driver) return null;

      const driverClass = driver.driverClassId
        ? await get(driver.driverClassId)
        : null;

      return {
        ...publicDriver(driver, true),
        driverClass: driverClass?.displayName ?? null,
        driverClassObj: driverClass,
      };
    };

    const reports = await ctx.db
      .query("reports")
      .withIndex("by_status", (q) => q.eq("status", "reviewed"))
      .order("desc")
      .collect();

    const populatedReports = await Promise.all(
      reports.map(async (report) => {
        const reportingDriver = report.reportingDriverId
          ? await get(report.reportingDriverId)
          : null;
        const reportingUser = report.reportingUserId
          ? await get(report.reportingUserId)
          : null;
        const reportedDriver = await populateDriverWithClass(
          report.reportedDriverId,
        );

        const reviews = await ctx.db
          .query("reviews")
          .withIndex("by_report", (q) => q.eq("reportId", report._id))
          .collect();

        const reviewCount = reviews.length;

        // Get atFaultDriverId from latest current-target review if not set
        let atFaultDriver = await populateDriverWithClass(
          report.atFaultDriverId,
        );

        if (!atFaultDriver) {
          const latestReview = latestReviewForCurrentTarget(reviews, report);
          if (latestReview?.atFaultDriverId) {
            atFaultDriver = await populateDriverWithClass(
              latestReview.atFaultDriverId,
            );
          }
        }

        const event = report.eventId ? await get(report.eventId) : null;
        const race = report.raceId ? await get(report.raceId) : null;

        return {
          ...visibleReport(ctx, report),
          reportingDriver: publicDriver(reportingDriver, isStaff(ctx)),
          reportingUser: publicUser(reportingUser),
          reportedDriver,
          atFaultDriver,
          event,
          race,
          reviewCount,
        };
      }),
    );

    return populatedReports;
  },
});

export const create = protectedMutation("reportingUserId")({
  args: {
    reportingUserId: v.id("users"),
    reportingDriverId: v.optional(v.id("drivers")),
    reportedDriverId: v.id("drivers"),
    eventId: v.id("events"),
    raceId: v.id("races"),
    lap: v.string(),
    turn: v.string(),
    description: v.string(),
    videoLink: v.optional(v.string()),
    videoTimestamp: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireRole(ctx, args.reportingUserId, ["driver"]);
    // Validate that reporting and reported drivers are different if reportingDriverId is provided
    if (
      args.reportingDriverId &&
      args.reportingDriverId === args.reportedDriverId
    ) {
      throw new Error("Reporting and reported driver cannot be the same");
    }

    // Validate reporting driver exists if provided
    if (args.reportingDriverId) {
      const reportingDriver = await ctx.db.get(args.reportingDriverId);
      if (!reportingDriver || reportingDriver.userId !== ctx.actor.userId) {
        throw new UserFacingError("Reporting driver must be linked to your account");
      }
    }

    // Validate all referenced entities exist
    const [reportedDriver, event, race] = await Promise.all([
      ctx.db.get(args.reportedDriverId),
      ctx.db.get(args.eventId),
      ctx.db.get(args.raceId),
    ]);

    if (!reportedDriver) throw new Error("Reported driver not found");
    if (!event) throw new Error("Event not found");
    if (!race) throw new Error("Session not found");

    // Validate race belongs to event
    if (race.eventId !== args.eventId) {
      throw new Error("Session does not belong to the selected event");
    }

    // Check if series is locked
    const series = await ctx.db.get(event.seriesId);
    if (series && series.isReportingLocked === true) {
      throw new UserFacingError("Reports have been locked for this series");
    }

    // Check if reporting window has closed
    if (series && series.reportingOpenTime && series.reportingCloseDuration) {
      const { closeTime } = getReportingWindow(
        new Date(event.eventDate),
        series.reportingOpenTime,
        series.reportingCloseDuration,
      );
      const now = new Date();
      if (now > closeTime) {
        throw new UserFacingError(
          `Reporting closed at ${closeTime.toISOString()}. Reports can no longer be submitted for this event.`,
        );
      }
    }

    const trimmedVideoLink = args.videoLink?.trim();
    const trimmedVideoTimestamp = args.videoTimestamp?.trim();
    if (
      series?.requireVideoEvidence &&
      (!trimmedVideoLink || !trimmedVideoTimestamp)
    ) {
      throw new UserFacingError(
        "Video link and video timestamp are required for this series",
      );
    }

    // Generate next reportId using sharded counter
    await reportCounter.inc(ctx, "reportId");
    const nextReportId = await reportCounter.count(ctx, "reportId");

    const now = Date.now();
    const reportId = await ctx.db.insert("reports", {
      reportingUserId: args.reportingUserId,
      reportingDriverId: args.reportingDriverId,
      reportedDriverId: args.reportedDriverId,
      eventId: args.eventId,
      raceId: args.raceId,
      lap: args.lap,
      turn: args.turn,
      description: args.description,
      videoLink: trimmedVideoLink,
      videoTimestamp: trimmedVideoTimestamp,
      reportDate: now,
      status: "pending",
      isFinalized: false,
      reportId: nextReportId,
      createdAt: now,
      updatedAt: now,
    });

    return reportId;
  },
});

export const update = protectedMutation("currentUserId")({
  args: {
    currentUserId: v.id("users"),
    reportId: v.id("reports"),
    reportedDriverId: v.optional(v.id("drivers")),
    eventId: v.optional(v.id("events")),
    raceId: v.optional(v.id("races")),
    lap: v.optional(v.string()),
    turn: v.optional(v.string()),
    description: v.optional(v.string()),
    videoLink: v.optional(v.string()),
    videoTimestamp: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { currentUserId, reportId, ...updates } = args;

    const report = await ctx.db.get(reportId);
    if (!report) {
      throw new Error("Report not found");
    }

    if (report.isFinalized) {
      throw new UserFacingError("Cannot edit a finalized report");
    }

    const caller = await ctx.db.get(currentUserId);
    if (!caller) {
      throw new UserFacingError("User not found");
    }
    // Report edits are league-manager-only data-integrity corrections.
    await requireRole(ctx, currentUserId as Id<"users">, ["league_manager"]);

    const nextEventId = updates.eventId ?? report.eventId;
    const nextRaceId = updates.raceId ?? report.raceId;

    if (updates.eventId !== undefined) {
      const event = await ctx.db.get(nextEventId);
      if (!event) {
        throw new UserFacingError("Event not found");
      }
    }

    if (updates.raceId !== undefined || updates.eventId !== undefined) {
      const race = await ctx.db.get(nextRaceId);
      if (!race) {
        throw new UserFacingError("Session not found");
      }
      if (race.eventId !== nextEventId) {
        throw new UserFacingError("Selected session does not belong to event");
      }
    }

    const nextEvent = await ctx.db.get(nextEventId);
    if (!nextEvent) {
      throw new UserFacingError("Event not found");
    }
    const nextSeries = await ctx.db.get(nextEvent.seriesId);

    const reportedDriverChanged =
      updates.reportedDriverId !== undefined &&
      String(updates.reportedDriverId) !== String(report.reportedDriverId);
    const eventChanged =
      updates.eventId !== undefined &&
      String(nextEventId) !== String(report.eventId);
    let seriesChanged = false;
    if (eventChanged) {
      const previousEvent = await ctx.db.get(report.eventId);
      seriesChanged =
        String(previousEvent?.seriesId ?? "") !== String(nextEvent.seriesId);
    }

    // Only re-validate the reported driver when the target itself changes or
    // the report moves to another series. An unchanged legacy driver (e.g.
    // one without a championship) must not block unrelated edits.
    if (reportedDriverChanged || seriesChanged) {
      const effectiveReportedDriverId =
        updates.reportedDriverId ?? report.reportedDriverId;
      const reportedDriverError = await validateReportedDriverForReport(
        ctx,
        { eventId: nextEventId, reportingDriverId: report.reportingDriverId },
        effectiveReportedDriverId,
      );
      if (reportedDriverError) {
        throw new UserFacingError(reportedDriverError);
      }
    }

    let existingReviews: any[] = [];
    if (reportedDriverChanged) {
      existingReviews = await ctx.db
        .query("reviews")
        .withIndex("by_report", (q) => q.eq("reportId", reportId))
        .collect();

      const nextReportedDriver = await ctx.db.get(
        updates.reportedDriverId as Id<"drivers">,
      );
      if (nextReportedDriver?.userId) {
        const reviewerConflict = existingReviews.some(
          (review: any) =>
            String(review.userId) === String(nextReportedDriver.userId) ||
            (review.secondStewardId &&
              String(review.secondStewardId) ===
                String(nextReportedDriver.userId)),
        );
        if (reviewerConflict) {
          throw new UserFacingError(
            "Cannot change the reported driver: the new reported driver authored an existing review on this report",
          );
        }
      }
    }

    const nextVideoLink =
      updates.videoLink !== undefined
        ? updates.videoLink.trim()
        : report.videoLink?.trim();
    const nextVideoTimestamp =
      updates.videoTimestamp !== undefined
        ? updates.videoTimestamp.trim()
        : report.videoTimestamp?.trim();

    if (
      nextSeries?.requireVideoEvidence &&
      (!nextVideoLink || !nextVideoTimestamp)
    ) {
      throw new UserFacingError(
        "Video link and video timestamp are required for this series",
      );
    }

    const cleanUpdates = Object.fromEntries(
      Object.entries({
        ...updates,
        videoLink: updates.videoLink !== undefined ? nextVideoLink : undefined,
        videoTimestamp:
          updates.videoTimestamp !== undefined ? nextVideoTimestamp : undefined,
      }).filter(([_, v]) => v !== undefined),
    );

    const now = Date.now();
    const incidentChanged = reportedDriverChanged || eventChanged || nextRaceId !== report.raceId;
    const invalidatedLink = incidentChanged && hasLinkedSelfReport(report)
      ? clearSelfReportEvidence(report)
      : undefined;
    await ctx.db.patch(reportId, {
      ...cleanUpdates,
      ...invalidatedLink,
      ...(incidentChanged ? { incidentChangedAt: now } : {}),
      updatedAt: now,
    });
    if (invalidatedLink) {
      await recordChanges(ctx, {
        tableName: "reports",
        documentId: reportId,
        changes: selfReportLinkChanges(report, false, invalidatedLink.isSelfReport),
        changedByUserId: currentUserId,
      });
    }

    if (reportedDriverChanged) {
      // Reviews written before assessed-driver tracking assessed the previous
      // driver (the target could not change before this mutation supported
      // it). Stamp that provenance so latest-review defaults stay accurate.
      for (const review of existingReviews) {
        if ((review as any).assessedReportedDriverId === undefined) {
          await ctx.db.patch(review._id, {
            assessedReportedDriverId: report.reportedDriverId,
          });
        }
      }

      await recordChanges(ctx, {
        tableName: "reports",
        documentId: reportId.toString(),
        changes: [
          {
            fieldName: "reportedDriverId",
            fromValue: report.reportedDriverId,
            toValue: updates.reportedDriverId,
          },
        ],
        changedByUserId: currentUserId as Id<"users">,
        source: "manual",
      });
    }

    return reportId;
  },
});

const finalizedDetailArgs = {
  reportId: v.id("reports"),
  lap: v.string(),
  turn: v.string(),
  description: v.string(),
  videoLink: v.string(),
  videoTimestamp: v.string(),
};

/** Verify the actor before correcting finalized incident details. */
export const updateFinalizedDetails = action({
  args: { sessionToken: v.string(), ...finalizedDetailArgs },
  handler: async (ctx, args): Promise<Id<"reports">> => {
    const { sessionToken, ...updates } = args;
    const { userId: currentUserId, testSessionToken } = await requireCorrectionActor(ctx, sessionToken);
    return await ctx.runMutation(internal.reports.updateFinalizedDetailsVerified, { ...updates, currentUserId, testSessionToken });
  },
});

export const updateFinalizedDetailsVerified = internalMutation({
  args: { currentUserId: v.id("users"), testSessionToken: v.optional(v.string()), ...finalizedDetailArgs },
  handler: async (ctx, args) => {
    await requireRole(ctx, args.currentUserId, ["league_manager"]);
    const report = await ctx.db.get(args.reportId);
    if (!report) throw new UserFacingError("Report not found");
    await assertCorrectionActorAndTarget(ctx, args.currentUserId, args.testSessionToken, report);
    if (!report.isFinalized) {
      throw new UserFacingError("Use the standard editor for reports that are not finalized");
    }
    const updates = {
      lap: args.lap.trim(),
      turn: args.turn.trim(),
      description: args.description.trim(),
      videoLink: args.videoLink.trim(),
      videoTimestamp: args.videoTimestamp.trim(),
    };
    if (!updates.lap || !updates.turn || updates.description.length < 20) {
      throw new UserFacingError("Lap, turn, and a description of at least 20 characters are required");
    }
    const event = await ctx.db.get(report.eventId);
    if (!event) throw new UserFacingError("Event not found");
    const series = await ctx.db.get(event.seriesId);
    if (!series) throw new UserFacingError("Series not found");
    if (series.requireVideoEvidence && (!updates.videoLink || !updates.videoTimestamp)) {
      throw new UserFacingError("Video link and video timestamp are required for this series");
    }
    const changes = compareAndBuildChanges(report, updates, [
      "lap", "turn", "description", "videoLink", "videoTimestamp",
    ]);
    if (changes.length > 0) {
      await ctx.db.patch(report._id, { ...updates, updatedAt: Date.now() });
      await recordChanges(ctx, {
        tableName: "reports",
        documentId: report._id,
        changes,
        changedByUserId: args.currentUserId,
        source: "manual",
      });
    }
    return report._id;
  },
});

export const markAsReviewed = protectedMutation("currentUserId")({
  args: { currentUserId: v.id("users"), reportId: v.id("reports") },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.currentUserId, ["steward", "head_steward", "league_manager"]);
    const report = await ctx.db.get(args.reportId);
    if (!report) {
      throw new Error("Report not found");
    }

    // Check if there's at least one review
    const reviews = await ctx.db
      .query("reviews")
      .withIndex("by_report", (q) => q.eq("reportId", args.reportId))
      .collect();

    if (reviews.length === 0) {
      throw new UserFacingError(
        "Report must have at least one review before marking as reviewed",
      );
    }

    await ctx.db.patch(args.reportId, {
      status: "reviewed",
      updatedAt: Date.now(),
    });

    return args.reportId;
  },
});

export const finalize = protectedMutation("userId")({
  args: {
    reportId: v.id("reports"),
    expectedUpdatedAt: v.optional(v.number()),
    userId: v.id("users"),
    finalDecision: v.string(),
    appliedPenalty: v.string(),
    atFaultDriverId: v.optional(v.id("drivers")),
    isNoDriverAtFault: v.optional(v.boolean()),
    officialNotes: v.string(),
    isSelfReport: v.optional(v.boolean()),
    isAdjusted: v.optional(v.boolean()),
    adjustedReason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.userId, ["head_steward", "league_manager"]);
    const report = await ctx.db.get(args.reportId);
    if (!report) {
      throw new Error("Report not found");
    }

    if (report.isFinalized) {
      return failure("Report is already finalized");
    }

    if (args.expectedUpdatedAt !== undefined && args.expectedUpdatedAt !== report.updatedAt) {
      return failure("This report changed while you were finalizing it. Review the current incident and try again.");
    }

    // Check if finalizing user has driver conflict
    const finalizerConflict = await checkUserDriverConflict(
      ctx,
      args.userId,
      report,
    );
    if (finalizerConflict.hasConflict) {
      const getConflictTypeText = (type: string) => {
        if (type === "reporting_user") return "reporting user";
        if (type === "reporting_driver") return "reporting driver";
        return "reported driver";
      };
      return failure(
        `You cannot finalize this report because you are involved as the ${getConflictTypeText(finalizerConflict.conflictType!)}${finalizerConflict.driverName ? ` (${finalizerConflict.driverName})` : ""}.`,
      );
    }

    const now = Date.now();
    const isNoDriverAtFault = args.isNoDriverAtFault ?? false;
    const effectiveAtFaultDriverId = isNoDriverAtFault
      ? undefined
      : (args.atFaultDriverId ?? report.reportedDriverId);

    const atFaultDriverError = await validateAtFaultDriverForReport(
      ctx,
      report,
      effectiveAtFaultDriverId,
    );
    if (atFaultDriverError) {
      return failure(atFaultDriverError);
    }

    let appliedPenaltyDoc: any = null;
    if (args.appliedPenalty) {
      appliedPenaltyDoc = await getPenalty(ctx, args.appliedPenalty);
    }

    await ctx.db.patch(args.reportId, {
      status: "finalized",
      isFinalized: true,
      finalDecision: args.finalDecision,
      appliedPenalty: args.appliedPenalty,
      atFaultDriverId: effectiveAtFaultDriverId,
      isNoDriverAtFault,
      officialNotes: args.officialNotes,
      isSelfReport: args.isSelfReport,
      finalizedBy: args.userId,
      finalizedAt: now,
      updatedAt: now,
    });

    const finalizeValues = {
      isSelfReport: args.isSelfReport,
      isAdjusted: args.isAdjusted,
      adjustedReason: args.adjustedReason,
      appliedPenalty: args.appliedPenalty,
      atFaultDriverId: effectiveAtFaultDriverId,
      finalDecision: args.finalDecision,
      isNoDriverAtFault,
    };

    const auditChanges = compareAndBuildChanges(
      report as any,
      finalizeValues,
      REPORT_AUDIT_FIELDS as any,
    );

    if (auditChanges.length > 0) {
      await recordChanges(ctx, {
        tableName: "reports",
        documentId: args.reportId.toString(),
        changes: auditChanges,
        changedByUserId: args.userId,
        source: "manual",
      });
    }

    const event = await ctx.db.get(report.eventId);
    if (event) {
      await recalculateSeriesLicensePoints(ctx, event.seriesId);
    }

    return success(args.reportId);
  },
});

export const updateFinalizedDecision = protectedMutation("userId")({
  args: {
    reportId: v.id("reports"),
    userId: v.id("users"),
    finalDecision: v.string(),
    appliedPenalty: v.string(),
    atFaultDriverId: v.optional(v.id("drivers")),
    isNoDriverAtFault: v.optional(v.boolean()),
    officialNotes: v.string(),
    isSelfReport: v.optional(v.boolean()),
    isAdjusted: v.optional(v.boolean()),
    adjustedReason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const report = await ctx.db.get(args.reportId);
    if (!report) {
      throw new Error("Report not found");
    }

    if (!report.isFinalized) {
      throw new UserFacingError(
        "Cannot edit a report that has not been finalized",
      );
    }

    await requireExactRole(ctx, args.userId, ["head_steward", "league_manager"]);

    const updates = {
      finalDecision: args.finalDecision,
      appliedPenalty: args.appliedPenalty,
      atFaultDriverId: args.isNoDriverAtFault
        ? undefined
        : args.atFaultDriverId,
      isNoDriverAtFault: args.isNoDriverAtFault ?? false,
      officialNotes: args.officialNotes,
      isSelfReport: args.isSelfReport,
    };

    const atFaultDriverError = await validateAtFaultDriverForReport(
      ctx,
      report,
      updates.atFaultDriverId,
    );
    if (atFaultDriverError) {
      return failure(atFaultDriverError);
    }

    const now = Date.now();
    await ctx.db.patch(args.reportId, {
      ...updates,
      isEdited: true,
      editedBy: args.userId,
      editedAt: now,
      updatedAt: now,
    });

    const auditChanges = compareAndBuildChanges(
      report as any,
      updates as any,
      REPORT_AUDIT_FIELDS as any,
    );

    if (auditChanges.length > 0) {
      await recordChanges(ctx, {
        tableName: "reports",
        documentId: args.reportId.toString(),
        changes: auditChanges,
        changedByUserId: args.userId,
        source: "manual",
      });
    }

    const event = await ctx.db.get(report.eventId);
    if (event) {
      await recalculateSeriesLicensePoints(ctx, event.seriesId);
    }

    return success(args.reportId);
  },
});

export const createBySteward = protectedMutation("reportingUserId")({
  args: {
    reportingUserId: v.id("users"),
    reportedDriverId: v.id("drivers"),
    eventId: v.id("events"),
    raceId: v.id("races"),
    lap: v.string(),
    turn: v.string(),
    description: v.optional(v.string()),
    incidentDescription: v.string(),
    reviewNotes: v.optional(v.string()),
    recommendedPenalty: v.string(),
    atFaultDriverId: v.optional(v.id("drivers")),
    isNoDriverAtFault: v.optional(v.boolean()),
    videoLink: v.optional(v.string()),
    videoTimestamp: v.optional(v.string()),
    secondStewardId: v.optional(v.id("users")),
    isSelfReport: v.optional(v.boolean()),
    isAdjusted: v.optional(v.boolean()),
    candidateForStandardization: v.optional(v.boolean()),
    adjustedReason: v.optional(v.string()),
    reportNumber: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.reportingUserId, ["steward", "head_steward", "league_manager"]);
    const now = Date.now();

    // Check if series is locked
    const event = await ctx.db.get(args.eventId);
    if (!event) {
      throw new Error("Event not found");
    }
    const series = await ctx.db.get(event.seriesId);
    if (series && series.isReportingLocked === true) {
      throw new UserFacingError("Reports have been locked for this series");
    }

    // Get all drivers linked to reporting user
    const reportingUserDrivers = await ctx.db
      .query("drivers")
      .withIndex("by_user_id", (q: any) => q.eq("userId", args.reportingUserId))
      .collect();

    const reportingUserDriverIds = reportingUserDrivers.map((d: any) => d._id);

    // Check if reporting steward is the reported driver
    if (
      reportingUserDriverIds.some((id: any) => id === args.reportedDriverId)
    ) {
      const conflictDriver = reportingUserDrivers.find(
        (d: any) => d._id === args.reportedDriverId,
      );
      return failure(
        `You cannot create a steward incident for yourself. You are the reported driver (${conflictDriver?.driverName}).`,
      );
    }

    // Check if second steward has driver conflict
    if (args.secondStewardId) {
      const secondStewardDrivers = await ctx.db
        .query("drivers")
        .withIndex("by_user_id", (q: any) =>
          q.eq("userId", args.secondStewardId),
        )
        .collect();

      const secondStewardDriverIds = secondStewardDrivers.map(
        (d: any) => d._id,
      );

      if (
        secondStewardDriverIds.some((id: any) => id === args.reportedDriverId)
      ) {
        const conflictDriver = secondStewardDrivers.find(
          (d: any) => d._id === args.reportedDriverId,
        );
        const secondSteward = await ctx.db.get(args.secondStewardId);
        return failure(
          `${secondSteward?.name || "The second steward"} cannot review this report because they are the reported driver (${conflictDriver?.driverName}).`,
        );
      }
    }

    const reportId = await ctx.db.insert("reports", {
      reportingUserId: args.reportingUserId,
      reportedDriverId: args.reportedDriverId,
      eventId: args.eventId,
      raceId: args.raceId,
      lap: args.lap,
      turn: args.turn,
      description: args.description ?? args.incidentDescription,
      videoLink: args.videoLink,
      videoTimestamp: args.videoTimestamp,
      reportDate: now,
      status: "pending",
      isFinalized: false,
      reportId: args.reportNumber,
      isSelfReport: args.isSelfReport,
      isStewardReported: true,
      createdAt: now,
      updatedAt: now,
    });

    // Validate that adjustedReason is provided when isAdjusted is true
    if (
      args.isAdjusted &&
      (!args.adjustedReason || args.adjustedReason.trim() === "")
    ) {
      return failure(
        "Adjusted reason is required when the incident is marked as adjusted",
      );
    }

    const reviewData = {
      userId: args.reportingUserId,
      reportId: reportId,
      incidentDescription: args.incidentDescription,
      reviewNotes: args.reviewNotes || "",
      recommendedPenalty: args.recommendedPenalty,
      atFaultDriverId: args.isNoDriverAtFault
        ? undefined
        : args.atFaultDriverId,
      isNoDriverAtFault: args.isNoDriverAtFault ?? false,
      videoTimestamp: args.videoTimestamp,
      isSelfReport: args.isSelfReport,
      isAdjusted: args.isAdjusted,
      candidateForStandardization: args.candidateForStandardization,
      adjustedReason: args.adjustedReason,
      reviewDate: now,
      createdAt: now,
      updatedAt: now,
    };

    const primaryReviewId = await ctx.db.insert("reviews", reviewData);

    if (args.secondStewardId) {
      const secondReviewId = await ctx.db.insert("reviews", {
        ...reviewData,
        userId: args.secondStewardId,
        linkedReviewId: primaryReviewId,
      });

      await ctx.db.patch(primaryReviewId, { linkedReviewId: secondReviewId });

      await ctx.db.patch(reportId, {
        status: "reviewed",
        updatedAt: now,
      });
    }

    return success(reportId);
  },
});

export const reject = protectedMutation("currentUserId")({
  args: {
    currentUserId: v.id("users"),
    reportId: v.id("reports"),
    finalDecision: v.string(),
  },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.currentUserId, ["head_steward", "league_manager"]);
    const report = await ctx.db.get(args.reportId);
    if (!report) {
      throw new Error("Report not found");
    }

    if (report.isFinalized) {
      return failure("Report is already finalized");
    }

    await ctx.db.patch(args.reportId, {
      status: "rejected",
      isFinalized: true,
      finalDecision: args.finalDecision,
      officialNotes: "",
      updatedAt: Date.now(),
    });

    return success(args.reportId);
  },
});

function summarizeReports(reports: Iterable<Doc<"reports">>) {
  const counts = { total: 0, pending: 0, reviewed: 0, finalized: 0, rejected: 0 };
  for (const report of reports) {
    counts.total++;
    counts[report.status]++;
  }
  return counts;
}

export const getStats = query({
  args: {},
  handler: async (ctx) => {
    requireStaff(ctx);
    return summarizeReports(await ctx.db.query("reports").collect());
  },
});

export const getQueueCounts = query({
  args: {},
  handler: async (ctx) => {
    requireStaff(ctx);
    const [pending, reviewed] = await Promise.all([
      ctx.db.query("reports").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
      ctx.db.query("reports").withIndex("by_status", (q) => q.eq("status", "reviewed")).collect(),
    ]);
    return { pending: pending.length, readyForFinalization: reviewed.length };
  },
});

const dashboardStatusValidator = v.union(
  v.literal("pending"),
  v.literal("reviewed"),
  v.literal("finalized"),
  v.literal("rejected"),
);

export const getDashboardStats = query({
  args: {
    seriesId: v.optional(v.id("series")),
  },
  handler: async (ctx, args) => {
    requireStaff(ctx);
    const { seriesId } = args;
    if (!seriesId) {
      return summarizeReports(await ctx.db.query("reports").collect());
    }

    const events = await ctx.db.query("events")
      .withIndex("by_series", (q) => q.eq("seriesId", seriesId))
      .collect();
    const reportsByEvent = await Promise.all(events.map((event) =>
      ctx.db.query("reports")
        .withIndex("by_event", (q) => q.eq("eventId", event._id))
        .collect(),
    ));
    return summarizeReports(reportsByEvent.flat());
  },
});

export const getPreviousWeekEventStatus = query({
  args: {},
  handler: async (ctx) => {
    requireStaff(ctx);
    const endOfToday = new Date();
    endOfToday.setUTCHours(23, 59, 59, 999);
    const latestAllowedEventDate = endOfToday.getTime();

    const seriesList = await ctx.db.query("series").collect();
    const activeSeries = seriesList.filter(
      (series) => series.isActive !== false,
    );
    const activeSeriesIds = new Set(
      activeSeries.map((series) => series._id.toString()),
    );
    const seriesById = new Map(
      activeSeries.map((series) => [series._id.toString(), series]),
    );

    if (activeSeries.length === 0) {
      return [];
    }

    const events = await ctx.db
      .query("events")
      .withIndex("by_date")
      .order("desc")
      .collect();

    const latestEventBySeries = new Map<string, (typeof events)[number]>();
    for (const event of events) {
      const seriesId = event.seriesId.toString();
      if (!activeSeriesIds.has(seriesId)) {
        continue;
      }

      if (event.eventDate > latestAllowedEventDate) {
        continue;
      }

      const currentLatest = latestEventBySeries.get(seriesId);
      if (
        !currentLatest ||
        event.eventDate > currentLatest.eventDate ||
        (event.eventDate === currentLatest.eventDate &&
          event.createdAt > currentLatest.createdAt)
      ) {
        latestEventBySeries.set(seriesId, event);
      }
    }

    const results = [];
    for (const series of activeSeries) {
      const event = latestEventBySeries.get(series._id.toString());
      if (!event) {
        results.push({
          series: { id: series._id, name: series.name },
          event: null,
          stats: { pending: 0, reviewed: 0, finalized: 0 },
        });
        continue;
      }

      const reports = await ctx.db
        .query("reports")
        .withIndex("by_event", (q) => q.eq("eventId", event._id))
        .collect();

      results.push({
        series: { id: series._id, name: series.name },
        event: {
          eventNumber: event.eventNumber,
          trackName: event.trackName,
          eventDate: event.eventDate,
        },
        stats: {
          pending: reports.filter((report) => report.status === "pending")
            .length,
          reviewed: reports.filter((report) => report.status === "reviewed")
            .length,
          finalized: reports.filter((report) => report.status === "finalized")
            .length,
        },
      });
    }

    return results.sort((a, b) => a.series.name.localeCompare(b.series.name));
  },
});

export const listDashboard = query({
  args: {
    seriesId: v.optional(v.id("series")),
    status: v.optional(dashboardStatusValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireStaff(ctx);
    const reports = await ctx.db
      .query("reports")
      .withIndex("by_date")
      .order("desc")
      .collect();

    const eventCache = new Map<string, any>();
    const seriesCache = new Map<string, any>();
    const result: any[] = [];

    for (const report of reports) {
      if (args.status && report.status !== args.status) {
        continue;
      }

      const eventId = report.eventId.toString();
      if (!eventCache.has(eventId)) {
        eventCache.set(eventId, await ctx.db.get(report.eventId));
      }
      const event = eventCache.get(eventId);
      if (!event) {
        continue;
      }

      if (args.seriesId && event.seriesId !== args.seriesId) {
        continue;
      }

      const seriesId = event.seriesId.toString();
      if (!seriesCache.has(seriesId)) {
        seriesCache.set(seriesId, await ctx.db.get(event.seriesId));
      }
      const series = seriesCache.get(seriesId);

      result.push({
        _id: report._id,
        reportId: report.reportId ?? null,
        reportDate: report.reportDate,
        status: report.status,
        reportingUserId: report.reportingUserId ?? null,
        seriesId: event.seriesId,
        seriesName: series?.name ?? "Unknown Series",
        eventName: `Event ${event.eventNumber} - ${event.trackName}`,
      });

      if (args.limit && result.length >= args.limit) {
        break;
      }
    }

    return result;
  },
});

export const getDriverFinalizedReports = query({
  args: {
    driverId: v.id("drivers"),
    limit: v.optional(v.number()),
    skip: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const actor = ctx.actor;
    if (!isStaff(ctx)) {
      const driver = await ctx.db.get(args.driverId);
      if (!driver || driver.userId !== actor.userId) throw new UserFacingError("Report not found");
    }
    let reports = await ctx.db
      .query("reports")
      .withIndex("by_reporting_driver", (q) =>
        q.eq("reportingDriverId", args.driverId),
      )
      .filter((q) => q.eq(q.field("status"), "finalized"))
      .order("desc")
      .collect();

    const total = reports.length;

    if (args.skip) {
      reports = reports.slice(args.skip);
    }
    if (args.limit) {
      reports = reports.slice(0, args.limit);
    }

    const populatedReports = await Promise.all(
      reports.map(async (report) => {
        const reportingDriver = report.reportingDriverId
          ? await ctx.db.get(report.reportingDriverId)
          : null;
        const reportedDriver = report.reportedDriverId
          ? await ctx.db.get(report.reportedDriverId)
          : null;
        const event = report.eventId ? await ctx.db.get(report.eventId) : null;
        const race = report.raceId ? await ctx.db.get(report.raceId) : null;

        let appliedPenaltyObj = null;
        if (report.appliedPenalty) {
          appliedPenaltyObj = await getPenalty(ctx, report.appliedPenalty);
        }

        return {
          ...visibleReport(ctx, report),
          reportingDriver: publicDriver(reportingDriver, isStaff(ctx)),
          reportedDriver: publicDriver(reportedDriver, isStaff(ctx)),
          event,
          race,
          appliedPenalty: appliedPenaltyObj,
        };
      }),
    );

    return { reports: populatedReports, total };
  },
});

export const getDriverIndividualPenalties = query({
  args: { driverId: v.id("drivers") },
  handler: async (ctx, args) => {
    const actor = ctx.actor;
    if (!isStaff(ctx)) {
      const driver = await ctx.db.get(args.driverId);
      if (!driver || driver.userId !== actor.userId) throw new UserFacingError("Report not found");
    }
    const reports = await ctx.db
      .query("reports")
      .withIndex("by_at_fault_driver", (q) =>
        q.eq("atFaultDriverId", args.driverId),
      )
      .filter((q) => q.eq(q.field("status"), "finalized"))
      .collect();

    const penalties = await Promise.all(
      reports.map(async (report) => {
        const [event, race, appliedPenalty] = await Promise.all([
          ctx.db.get(report.eventId),
          ctx.db.get(report.raceId),
          report.appliedPenalty
            ? await getPenalty(ctx, report.appliedPenalty)
            : null,
        ]);

        return {
          reportId: report.reportId || null,
          reportDate: report.reportDate,
          finalizedAt: report.finalizedAt ?? report.reportDate,
          event,
          race,
          lap: report.lap,
          turn: report.turn,
          appliedPenalty,
          finalDecision: report.finalDecision,
          isSelfReport: report.isSelfReport ?? false,
        };
      }),
    );

    const penaltiesWithPenalty = penalties.filter(
      (p) => p.appliedPenalty !== null,
    );

    return penaltiesWithPenalty.sort((a, b) => {
      const pointsA = getEffectiveLicensePoints(
        a.appliedPenalty as any,
        a.isSelfReport,
      );
      const pointsB = getEffectiveLicensePoints(
        b.appliedPenalty as any,
        b.isSelfReport,
      );

      if (pointsA !== pointsB) {
        return pointsB - pointsA;
      }

      return b.finalizedAt - a.finalizedAt;
    });
  },
});

// Debug queries
export const getEventExportData = query({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    requireStaff(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event) {
      return [];
    }

    const reports = await ctx.db
      .query("reports")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .collect();

    const exportRows = await Promise.all(
      reports.map(async (report) => {
        if (report.status !== "finalized" && report.status !== "reviewed") {
          return null;
        }

        let review: any = null;
        const reviews = await ctx.db
          .query("reviews")
          .withIndex("by_report", (q) => q.eq("reportId", report._id))
          .collect();

        review = latestReviewForCurrentTarget(reviews, report);

        if (report.status === "reviewed" && !review?.recommendedPenalty) {
          return null;
        }

        const isNoDriverAtFault =
          report.status === "reviewed"
            ? Boolean(review?.isNoDriverAtFault)
            : Boolean(report.isNoDriverAtFault);

        if (isNoDriverAtFault) {
          return null;
        }

        const atFaultDriverId =
          report.atFaultDriverId || report.reportedDriverId;
        const atFaultDriver = await ctx.db.get(atFaultDriverId);

        if (
          atFaultDriver &&
          (!atFaultDriver.championshipId ||
            atFaultDriver.championshipId !== event.seriesId)
        ) {
          return null;
        }

        let userOfficialName: string | undefined;
        if (atFaultDriver?.userId) {
          const user = await ctx.db.get(atFaultDriver.userId);
          userOfficialName = user?.officialName;
        }
        const displayName = atFaultDriver
          ? userOfficialName ||
            atFaultDriver.officialName ||
            atFaultDriver.driverName
          : null;

        let driverClassDisplayName: string | null = null;
        if (atFaultDriver?.driverClassId) {
          const driverClass = await ctx.db.get(atFaultDriver.driverClassId);
          driverClassDisplayName = driverClass?.displayName ?? null;
        }

        let incidentDescription: string;
        if (report.status === "finalized") {
          incidentDescription = report.finalDecision ?? "";
        } else {
          incidentDescription = review?.incidentDescription ?? "";
        }

        let appliedPenalty: any = null;
        if (report.status === "finalized" && report.appliedPenalty) {
          appliedPenalty = await getPenalty(ctx, report.appliedPenalty);
        } else if (report.status === "reviewed" && review?.recommendedPenalty) {
          appliedPenalty = await getPenalty(ctx, review.recommendedPenalty);
        }

        const lapNumber = parseInt(report.lap || "0", 10);
        const isLap1 = !isNaN(lapNumber) && lapNumber === 1;

        let timePenaltySeconds = 0;
        let licensePoints: number | null = null;

        if (appliedPenalty) {
          const baseTimePenalty = isLap1
            ? (appliedPenalty.timePenaltyLap1 ??
              appliedPenalty.timePenalty ??
              0)
            : (appliedPenalty.timePenalty ?? 0);
          const selfReportReduction = appliedPenalty.selfReportReduction ?? 0;
          timePenaltySeconds =
            appliedPenalty && report.isSelfReport
              ? Math.max(0, baseTimePenalty - selfReportReduction)
              : baseTimePenalty;
          licensePoints = getEffectiveLicensePoints(
            appliedPenalty,
            report.isSelfReport,
          );
        }

        const stewardNames: string[] = [];
        for (const r of reviews) {
          const reviewer = await ctx.db.get(r.userId);
          if (reviewer?.name) {
            stewardNames.push(reviewer.name);
          }
        }

        let finalizedByName: string | null = null;
        if (report.finalizedBy) {
          const finalizedByUser = await ctx.db.get(report.finalizedBy);
          finalizedByName = finalizedByUser?.name ?? null;
        }

        const isAdjusted = review?.isAdjusted ?? false;
        const adjustedReason = isAdjusted ? (review?.adjustedReason ?? "") : "";

        return {
          carNumber: atFaultDriver?.driverNumber ?? null,
          driverName: displayName,
          driverClass: driverClassDisplayName,
          ticketNumber: report.reportId ?? null,
          lap: report.lap ?? null,
          turn: report.turn ?? null,
          incidentDescription,
          isAdjusted,
          isSelfReport: report.isSelfReport ?? false,
          timePenaltySeconds,
          licensePoints,
          stewardNames: stewardNames.join("; "),
          finalizedByName,
          adjustedReason,
          raceId: report.raceId,
        };
      }),
    );

    const validRows = exportRows.filter((row) => row !== null);

    const races = await ctx.db
      .query("races")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .collect();

    const raceMap = new Map(races.map((r) => [r._id.toString(), r.raceNumber]));

    validRows.sort((a, b) => {
      const raceNumA = raceMap.get(a!.raceId.toString()) ?? 0;
      const raceNumB = raceMap.get(b!.raceId.toString()) ?? 0;
      if (raceNumA !== raceNumB) return raceNumA - raceNumB;
      return (a!.ticketNumber ?? 0) - (b!.ticketNumber ?? 0);
    });

    return validRows.map((row) => {
      const { raceId, ...rest } = row!;
      return rest;
    });
  },
});

export const debugReportState = internalQuery({
  args: { reportId: v.id("reports") },
  handler: async (ctx, args) => {
    console.log(`[DEBUG] Getting debug state for report: ${args.reportId}`);

    const report = await ctx.db.get(args.reportId);
    if (!report) {
      console.log(`[DEBUG] Report not found: ${args.reportId}`);
      return null;
    }

    console.log(`[DEBUG] Report fields:`, {
      reportingUserId: report.reportingUserId,
      reportingDriverId: report.reportingDriverId,
      reportedDriverId: report.reportedDriverId,
      status: report.status,
      isFinalized: report.isFinalized,
    });

    const [reportingDriver, reportedDriver, reportingUser, event, race] =
      await Promise.all([
        report.reportingDriverId ? ctx.db.get(report.reportingDriverId) : null,
        ctx.db.get(report.reportedDriverId),
        report.reportingUserId ? ctx.db.get(report.reportingUserId) : null,
        ctx.db.get(report.eventId),
        ctx.db.get(report.raceId),
      ]);

    const reviews = await ctx.db
      .query("reviews")
      .withIndex("by_report", (q) => q.eq("reportId", args.reportId))
      .collect();

    const reviewsWithUsers = await Promise.all(
      reviews.map(async (review) => {
        const user = await ctx.db.get(review.userId);
        return {
          ...review,
          user,
        };
      }),
    );

    return {
      report,
      reportingDriver: reportingDriver
        ? {
            driverId: reportingDriver._id,
            driverNumber: reportingDriver.driverNumber,
            driverName: reportingDriver.driverName,
            driverClassId: reportingDriver.driverClassId,
            username: reportingDriver.username,
            externalId: reportingDriver.externalId,
            userId: reportingDriver.userId,
          }
        : null,
      reportedDriver: reportedDriver
        ? {
            driverId: reportedDriver._id,
            driverNumber: reportedDriver.driverNumber,
            driverName: reportedDriver.driverName,
            driverClassId: reportedDriver.driverClassId,
            username: reportedDriver.username,
            externalId: reportedDriver.externalId,
            userId: reportedDriver.userId,
          }
        : null,
      reportingUser: reportingUser
        ? {
            userId: reportingUser._id,
            name: reportingUser.name,
            roleId: reportingUser.roleId,
            discordId: reportingUser.discordId,
            discordUsername: reportingUser.discordUsername,
          }
        : null,
      event,
      race,
      reviews: reviewsWithUsers,
    };
  },
});

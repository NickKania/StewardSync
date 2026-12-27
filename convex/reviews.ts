import { getPenalty, publicUser, requireStaff } from "./lib/reportAccess";
import { publicReport } from "./lib/selfReportEvidence";
import { action, internalMutation } from "./_generated/server";
import { protectedQuery as query, protectedMutation } from "./lib/protected";
import { internal } from "./_generated/api";
import { requireCorrectionActor } from "./lib/discordAuth";
import { assertCorrectionActorAndTarget } from "./lib/testMode";
import { v } from "convex/values";
import type { QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  checkUserDriverConflict,
  maybeMarkReportReviewed,
} from "./lib/reports";
import { UserFacingError } from "./lib/errors";
import { Result, success, failure } from "./lib/result";
import { recordChanges, compareAndBuildChanges } from "./lib/audit";
import { validateAtFaultDriverForReport } from "./lib/reportValidation";
import { requireExactRole, requireRole } from "./lib/auth";

const REVIEW_AUDIT_FIELDS = [
  "isSelfReport",
  "isAdjusted",
  "adjustedReason",
  "recommendedPenalty",
  "atFaultDriverId",
  "isNoDriverAtFault",
] as const;

// Fields whose submission constitutes a (re-)assessment of the incident.
// Metadata-only updates (e.g. candidateForStandardization from the finalize
// form) must not mark a review as assessing the current reported driver.
const ASSESSMENT_FIELDS = [
  "incidentDescription",
  "reviewNotes",
  "recommendedPenalty",
  "atFaultDriverId",
  "isNoDriverAtFault",
] as const;

const hasAssessmentFields = (updates: Record<string, unknown>): boolean =>
  ASSESSMENT_FIELDS.some((field) => updates[field] !== undefined);

const expectedIncidentChangedAtValidator = v.optional(v.union(v.number(), v.null()));

function assertCurrentIncident(
  report: { incidentChangedAt?: number },
  expectedIncidentChangedAt: number | null | undefined,
) {
  if (expectedIncidentChangedAt !== undefined && expectedIncidentChangedAt !== (report.incidentChangedAt ?? null)) {
    throw new UserFacingError("The report incident changed. Review the current incident and try again.");
  }
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    requireStaff(ctx);
    const reviews = await ctx.db.query("reviews").order("desc").collect();

    const populatedReviews = await Promise.all(
      reviews.map(async (review) => {
        const [user, report, linkedReview] = await Promise.all([
          ctx.db.get(review.userId),
          ctx.db.get(review.reportId),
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

        return {
          ...review,
          reviewer: publicUser(user),
          report: report ? publicReport(report) : null,
          linkedReview: linkedReviewWithReviewer,
        };
      }),
    );

    return populatedReviews;
  },
});

export const getByReport = query({
  args: { reportId: v.id("reports") },
  handler: async (ctx, args) => {
    requireStaff(ctx);
    const reviews = await ctx.db
      .query("reviews")
      .withIndex("by_report", (q) => q.eq("reportId", args.reportId))
      .collect();

    const populatedReviews = await Promise.all(
      reviews.map(async (review) => {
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

        return {
          ...review,
          reviewer: publicUser(user),
          linkedReview: linkedReviewWithReviewer,
        };
      }),
    );

    return populatedReviews;
  },
});

export const getByUser = query({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    requireStaff(ctx);
    const reviews = await ctx.db
      .query("reviews")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .order("desc")
      .collect();

    const populatedReviews = await Promise.all(
      reviews.map(async (review) => {
        const report = await ctx.db.get(review.reportId);
        const recommendedPenaltyObj = review.recommendedPenalty
          ? await getPenalty(ctx, review.recommendedPenalty)
          : null;
        return {
          ...review,
          report: report ? publicReport(report) : null,
          recommendedPenaltyObj,
        };
      }),
    );

    return populatedReviews;
  },
});

export const getById = query({
  args: { reviewId: v.id("reviews") },
  handler: async (ctx, args) => {
    requireStaff(ctx);
    const review = await ctx.db.get(args.reviewId);
    if (!review) return null;

    const [user, report, linkedReview] = await Promise.all([
      ctx.db.get(review.userId),
      ctx.db.get(review.reportId),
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

    return {
      ...review,
      reviewer: publicUser(user),
      report: report ? publicReport(report) : null,
      linkedReview: linkedReviewWithReviewer,
    };
  },
});

const REVIEWER_ROLES = ["steward", "head_steward", "league_manager"];

type FaultAssessment = Pick<Doc<"reviews">, "isNoDriverAtFault" | "atFaultDriverId">;

function effectiveFaultDriver(updates: FaultAssessment, current?: FaultAssessment) {
  return (updates.isNoDriverAtFault ?? current?.isNoDriverAtFault)
    ? undefined
    : updates.atFaultDriverId ?? current?.atFaultDriverId;
}

async function validateReviewDriver(
  ctx: QueryCtx,
  report: Doc<"reports">,
  driverId: Id<"drivers"> | undefined,
  primaryId: Id<"users">,
  secondId?: Id<"users">,
) {
  if (!driverId) return null;
  const error = await validateAtFaultDriverForReport(ctx, report, driverId);
  if (error) return error;
  const owner = (await ctx.db.get(driverId))?.userId;
  if (owner && (owner === primaryId || owner === secondId)) {
    return "A reviewer cannot be the at-fault driver.";
  }
  return null;
}

async function validateSecondSteward(
  ctx: QueryCtx,
  report: Doc<"reports">,
  primaryId: Id<"users">,
  secondId: Id<"users">,
) {
  if (secondId === primaryId) return "The second steward must be a different reviewer.";
  const steward = await ctx.db.get(secondId);
  if (!steward) return "Second steward not found.";
  const role = await ctx.db.get(steward.roleId);
  if (!role || !REVIEWER_ROLES.includes(role.name)) {
    return "The second steward must have a reviewer role.";
  }

  const conflict = await checkUserDriverConflict(ctx, secondId, report);
  if (conflict.hasConflict) {
    const involvement = conflict.conflictType?.replace("_", " ");
    const name = conflict.driverName ? ` (${conflict.driverName})` : "";
    return `${steward.name || "The second steward"} cannot review this report because they are involved as the ${involvement}${name}.`;
  }
  return null;
}

export const create = protectedMutation("userId")({
  args: {
    userId: v.id("users"),
    expectedIncidentChangedAt: expectedIncidentChangedAtValidator,
    reportId: v.id("reports"),
    incidentDescription: v.string(),
    reviewNotes: v.string(),
    candidateForStandardization: v.optional(v.boolean()),
    recommendedPenalty: v.string(),
    atFaultDriverId: v.optional(v.id("drivers")),
    isNoDriverAtFault: v.optional(v.boolean()),
    videoTimestamp: v.optional(v.string()),
    secondStewardId: v.optional(v.id("users")),
    isSelfReport: v.optional(v.boolean()),
    isAdjusted: v.optional(v.boolean()),
    adjustedReason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.userId, REVIEWER_ROLES);
    const report = await ctx.db.get(args.reportId);
    if (!report) {
      throw new Error("Report not found");
    }
    assertCurrentIncident(report, args.expectedIncidentChangedAt);

    if (report.isFinalized) {
      return failure("Cannot review a finalized report");
    }

    const primaryConflict = await checkUserDriverConflict(
      ctx,
      args.userId,
      report,
    );
    if (primaryConflict.hasConflict) {
      const getConflictTypeText = (type: string) => {
        if (type === "reporting_user") return "reporting user";
        if (type === "reporting_driver") return "reporting driver";
        return "reported driver";
      };
      return failure(
        `You cannot review this report because you are involved as the ${getConflictTypeText(primaryConflict.conflictType!)}${primaryConflict.driverName ? ` (${primaryConflict.driverName})` : ""}.`,
      );
    }

    if (args.secondStewardId) {
      const error = await validateSecondSteward(ctx, report, args.userId, args.secondStewardId);
      if (error) return failure(error);
    }

    const existingReview = await ctx.db
      .query("reviews")
      .withIndex("by_report", (q) => q.eq("reportId", args.reportId))
      .filter((q) => q.eq(q.field("userId"), args.userId))
      .first();

    if (existingReview) {
      return failure("You have already submitted a review for this report");
    }

    if (args.secondStewardId) {
      const existingSecondReview = await ctx.db
        .query("reviews")
        .withIndex("by_report", (q) => q.eq("reportId", args.reportId))
        .filter((q) => q.eq(q.field("userId"), args.secondStewardId!))
        .first();

      if (existingSecondReview) {
        return failure(
          "Second steward has already submitted a review for this report",
        );
      }
    }

    if (
      args.isAdjusted &&
      (!args.adjustedReason || args.adjustedReason.trim() === "")
    ) {
      return failure(
        "Adjusted reason is required when the incident is marked as adjusted",
      );
    }

    const now = Date.now();
    const isNoDriverAtFault = args.isNoDriverAtFault ?? false;
    const effectiveAtFaultDriverId = effectiveFaultDriver(args);

    const atFaultDriverError = await validateReviewDriver(
      ctx, report, effectiveAtFaultDriverId, args.userId, args.secondStewardId,
    );
    if (atFaultDriverError) {
      return failure(atFaultDriverError);
    }

    const reviewData = {
      userId: args.userId,
      reportId: args.reportId,
      incidentDescription: args.incidentDescription,
      reviewNotes: args.reviewNotes,
      candidateForStandardization: args.candidateForStandardization,
      recommendedPenalty: args.recommendedPenalty,
      atFaultDriverId: effectiveAtFaultDriverId,
      assessedReportedDriverId: report.reportedDriverId,
      isNoDriverAtFault,
      videoTimestamp: args.videoTimestamp,
      isSelfReport: args.isSelfReport,
      isAdjusted: args.isAdjusted,
      adjustedReason: args.adjustedReason,
      reviewDate: now,
      selfReportAssessedAt: args.isSelfReport !== undefined ? now : undefined,
      createdAt: now,
      updatedAt: now,
    };

    const maybeMarkReviewed = async () => {
      await maybeMarkReportReviewed(ctx, report);
    };

    if (args.secondStewardId) {
      const primaryReviewId = await ctx.db.insert("reviews", reviewData);

      const secondReviewId = await ctx.db.insert("reviews", {
        ...reviewData,
        userId: args.secondStewardId,
        linkedReviewId: primaryReviewId,
      });

      await ctx.db.patch(primaryReviewId, { linkedReviewId: secondReviewId });

      const initialChanges: { fieldName: string; fromValue: unknown; toValue: unknown }[] = [];
      for (const field of REVIEW_AUDIT_FIELDS) {
        const value = reviewData[field];
        if (value !== undefined) {
          initialChanges.push({
            fieldName: field,
            fromValue: undefined,
            toValue: value,
          });
        }
      }

      if (initialChanges.length > 0) {
        await recordChanges(ctx, {
          tableName: "reviews",
          documentId: primaryReviewId.toString(),
          changes: initialChanges,
          changedByUserId: args.userId,
          source: "manual",
        });
      }

      if (args.videoTimestamp) {
        await ctx.db.patch(args.reportId, {
          videoTimestamp: args.videoTimestamp,
        });
      }

      await maybeMarkReviewed();

      return success(primaryReviewId);
    }

    const reviewId = await ctx.db.insert("reviews", reviewData);

    const initialChanges: { fieldName: string; fromValue: unknown; toValue: unknown }[] = [];
    for (const field of REVIEW_AUDIT_FIELDS) {
      const value = (reviewData as any)[field];
      if (value !== undefined) {
        initialChanges.push({
          fieldName: field,
          fromValue: undefined,
          toValue: value,
        });
      }
    }

    if (initialChanges.length > 0) {
      await recordChanges(ctx, {
        tableName: "reviews",
        documentId: reviewId.toString(),
        changes: initialChanges,
        changedByUserId: args.userId,
        source: "manual",
      });
    }

    if (args.videoTimestamp) {
      await ctx.db.patch(args.reportId, {
        videoTimestamp: args.videoTimestamp,
      });
    }

    await maybeMarkReviewed();

    return success(reviewId);
  },
});

const reviewCorrectionArgs = {
  reviewId: v.id("reviews"),
  incidentDescription: v.string(),
  atFaultDriverId: v.optional(v.id("drivers")),
  isNoDriverAtFault: v.boolean(),
};

/** Verify the actor before correcting a recorded assessment. */
export const correct = action({
  args: { sessionToken: v.string(), ...reviewCorrectionArgs },
  handler: async (ctx, args): Promise<Result<Id<"reviews">>> => {
    const { sessionToken, ...updates } = args;
    const { userId: currentUserId, testSessionToken } = await requireCorrectionActor(ctx, sessionToken);
    return await ctx.runMutation(internal.reviews.correctVerified, { ...updates, currentUserId, testSessionToken });
  },
});

export const correctVerified = internalMutation({
  args: { currentUserId: v.id("users"), testSessionToken: v.optional(v.string()), ...reviewCorrectionArgs },
  handler: async (ctx, args) => {
    await requireRole(ctx, args.currentUserId, ["league_manager"]);
    const review = await ctx.db.get(args.reviewId);
    if (!review) throw new UserFacingError("Review not found");
    const report = await ctx.db.get(review.reportId);
    if (!report) throw new UserFacingError("Report not found");
    const linkedReview = review.linkedReviewId
      ? await ctx.db.get(review.linkedReviewId)
      : null;
    if (review.linkedReviewId && (!linkedReview ||
      linkedReview.reportId !== review.reportId || linkedReview.linkedReviewId !== review._id)) {
      return failure("Joint review link is invalid; repair it before editing");
    }
    const reviews = linkedReview ? [review, linkedReview] : [review];
    await assertCorrectionActorAndTarget(
      ctx, args.currentUserId, args.testSessionToken, report, reviews.map(({ _id }) => _id),
    );

    const incidentDescription = args.incidentDescription.trim();
    if (!incidentDescription) {
      return failure("Incident description is required");
    }
    if (!args.isNoDriverAtFault && !args.atFaultDriverId) {
      return failure("Select an at-fault driver");
    }
    const atFaultDriverId = args.isNoDriverAtFault
      ? undefined
      : args.atFaultDriverId;
    const driverError = await validateAtFaultDriverForReport(ctx, report, atFaultDriverId);
    if (driverError) return failure(driverError);

    if (args.isNoDriverAtFault) {
      for (const assessment of reviews) {
        const penaltyId = assessment.recommendedPenalty
          ? ctx.db.normalizeId("penalties", assessment.recommendedPenalty)
          : null;
        const penalty = penaltyId ? await ctx.db.get(penaltyId) : null;
        if (!penalty?.allowNoDriverAtFault) {
          return failure("The recommended penalty requires an at-fault driver");
        }
      }
    }

    const updates = { incidentDescription, atFaultDriverId, isNoDriverAtFault: args.isNoDriverAtFault };
    const updatedAt = Date.now();
    for (const assessment of reviews) {
      const changes = compareAndBuildChanges(assessment, updates, [
        "incidentDescription", "atFaultDriverId", "isNoDriverAtFault",
      ]);
      if (changes.length === 0) continue;
      await ctx.db.patch(assessment._id, { ...updates, updatedAt });
      await recordChanges(ctx, {
        tableName: "reviews",
        documentId: assessment._id,
        changes,
        changedByUserId: args.currentUserId,
        source: "manual",
      });
    }
    return success(review._id);
  },
});

export const update = protectedMutation("userId")({
  args: {
    reviewId: v.id("reviews"),
    userId: v.id("users"),
    expectedIncidentChangedAt: expectedIncidentChangedAtValidator,
    incidentDescription: v.optional(v.string()),
    reviewNotes: v.optional(v.string()),
    candidateForStandardization: v.optional(v.boolean()),
    recommendedPenalty: v.optional(v.string()),
    atFaultDriverId: v.optional(v.id("drivers")),
    isNoDriverAtFault: v.optional(v.boolean()),
    videoTimestamp: v.optional(v.string()),
    isSelfReport: v.optional(v.boolean()),
    isAdjusted: v.optional(v.boolean()),
    adjustedReason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.userId, REVIEWER_ROLES);
    const { reviewId, userId, expectedIncidentChangedAt, ...updates } = args;

    const review = await ctx.db.get(reviewId);
    if (!review) {
      throw new Error("Review not found");
    }
    if (review.userId !== args.userId) {
      await requireExactRole(ctx, args.userId, ["head_steward", "league_manager"]);
    }

    const report = await ctx.db.get(review.reportId);
    if (!report) {
      throw new Error("Report not found");
    }
    assertCurrentIncident(report, expectedIncidentChangedAt);
    if (report.isFinalized) {
      throw new UserFacingError("Cannot update review for a finalized report");
    }

    if (
      updates.isAdjusted === true &&
      (!updates.adjustedReason || updates.adjustedReason.trim() === "")
    ) {
      throw new UserFacingError(
        "Adjusted reason is required when the incident is marked as adjusted",
      );
    }

    // Check if trying to clear adjustedReason on an adjusted review
    if (
      review.isAdjusted &&
      !updates.isAdjusted &&
      updates.adjustedReason !== undefined &&
      updates.adjustedReason.trim() === ""
    ) {
      throw new UserFacingError(
        "Cannot clear adjusted reason for an adjusted incident",
      );
    }

    const cleanUpdates = Object.fromEntries(
      Object.entries(updates).filter(([_, v]) => v !== undefined),
    ) as Record<string, any>;
    if (updates.isNoDriverAtFault === true) {
      cleanUpdates["atFaultDriverId"] = undefined;
    }

    const linked = review.linkedReviewId ? await ctx.db.get(review.linkedReviewId) : null;
    const atFaultDriverError = await validateReviewDriver(
      ctx, report, effectiveFaultDriver(updates, review), review.userId, linked?.userId,
    );
    if (atFaultDriverError) {
      return failure(atFaultDriverError);
    }

    const auditChanges = compareAndBuildChanges(
      review as any,
      cleanUpdates,
      REVIEW_AUDIT_FIELDS as any,
    );

    const isAssessment = hasAssessmentFields(updates);
    const now = Date.now();
    await ctx.db.patch(reviewId, {
      ...cleanUpdates,
      ...(updates.isSelfReport !== undefined ? { selfReportAssessedAt: now } : {}),
      ...(isAssessment
        ? {
            assessedReportedDriverId: report.reportedDriverId,
            reviewDate: now,
          }
        : {}),
      updatedAt: now,
    });

    if (auditChanges.length > 0) {
      await recordChanges(ctx, {
        tableName: "reviews",
        documentId: reviewId.toString(),
        changes: auditChanges,
        changedByUserId: userId,
        source: "manual",
      });
    }

    await maybeMarkReportReviewed(ctx, report);

    return reviewId;
  },
});

export const updateWithSecondSteward = protectedMutation("userId")({
  args: {
    reviewId: v.id("reviews"),
    userId: v.id("users"),
    expectedIncidentChangedAt: expectedIncidentChangedAtValidator,
    secondStewardId: v.id("users"),
    incidentDescription: v.optional(v.string()),
    reviewNotes: v.optional(v.string()),
    candidateForStandardization: v.optional(v.boolean()),
    recommendedPenalty: v.optional(v.string()),
    atFaultDriverId: v.optional(v.id("drivers")),
    isNoDriverAtFault: v.optional(v.boolean()),
    videoTimestamp: v.optional(v.string()),
    isSelfReport: v.optional(v.boolean()),
    isAdjusted: v.optional(v.boolean()),
    adjustedReason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.userId, REVIEWER_ROLES);
    const review = await ctx.db.get(args.reviewId);
    if (!review) {
      throw new Error("Review not found");
    }
    if (review.userId !== args.userId) {
      await requireExactRole(ctx, args.userId, ["head_steward", "league_manager"]);
    }

    const report = await ctx.db.get(review.reportId);
    if (!report) {
      throw new Error("Report not found");
    }
    assertCurrentIncident(report, args.expectedIncidentChangedAt);

    if (report.isFinalized) {
      return failure("Cannot update a review for a finalized report");
    }

    const error = await validateSecondSteward(ctx, report, review.userId, args.secondStewardId);
    if (error) return failure(error);

    // Validate that adjustedReason is provided when isAdjusted is true
    if (
      args.isAdjusted &&
      (!args.adjustedReason || args.adjustedReason.trim() === "")
    ) {
      return failure(
        "Adjusted reason is required when the incident is marked as adjusted",
      );
    }

    const updates = {
      incidentDescription: args.incidentDescription,
      reviewNotes: args.reviewNotes,
      candidateForStandardization: args.candidateForStandardization,
      recommendedPenalty: args.recommendedPenalty,
      atFaultDriverId: args.isNoDriverAtFault ? undefined : args.atFaultDriverId,
      isNoDriverAtFault: args.isNoDriverAtFault,
      videoTimestamp: args.videoTimestamp,
      isSelfReport: args.isSelfReport,
      isAdjusted: args.isAdjusted,
      adjustedReason: args.adjustedReason,
    };

    const peers = (await ctx.db
      .query("reviews")
      .withIndex("by_report", (q) => q.eq("reportId", review.reportId))
      .collect()).filter((peer) => peer._id !== args.reviewId);

    const existingSecondReview = peers.find((peer) => peer.userId === args.secondStewardId);
    if (existingSecondReview && (
      existingSecondReview._id !== review.linkedReviewId ||
      existingSecondReview.linkedReviewId !== args.reviewId
    )) {
      await requireExactRole(ctx, args.userId, ["head_steward", "league_manager"]);
    }

    const partner = existingSecondReview ?? peers.find(
      (peer) => peer._id === review.linkedReviewId && peer.linkedReviewId === args.reviewId,
    );
    const driverId = effectiveFaultDriver(updates, review);
    const atFaultDriverError = await validateReviewDriver(
      ctx, report, driverId, review.userId, args.secondStewardId,
    );
    if (atFaultDriverError) return failure(atFaultDriverError);

    // A partial update can leave the partner with a different fault assessment.
    const partnerDriverId = effectiveFaultDriver(updates, partner);
    if (partnerDriverId && partnerDriverId !== driverId) {
      const partnerError = await validateReviewDriver(
        ctx, report, partnerDriverId, review.userId, args.secondStewardId,
      );
      if (partnerError) return failure(partnerError);
    }

    const cleanUpdates = Object.fromEntries(
      Object.entries(updates).filter(([_, v]) => v !== undefined),
    ) as Record<string, any>;
    if (args.isNoDriverAtFault === true) {
      cleanUpdates["atFaultDriverId"] = undefined;
    }

    const auditChanges = compareAndBuildChanges(
      review as any,
      cleanUpdates,
      REVIEW_AUDIT_FIELDS as any,
    );

    const isAssessment = hasAssessmentFields(updates);
    const now = Date.now();
    const assessmentStamp = isAssessment
      ? {
          assessedReportedDriverId: report.reportedDriverId,
          reviewDate: now,
        }
      : {};

    const selfReportStamp = updates.isSelfReport !== undefined ? { selfReportAssessedAt: now } : {};
    await ctx.db.patch(args.reviewId, {
      ...cleanUpdates,
      ...assessmentStamp,
      ...selfReportStamp,
      updatedAt: now,
    });

    if (auditChanges.length > 0) {
      await recordChanges(ctx, {
        tableName: "reviews",
        documentId: args.reviewId.toString(),
        changes: auditChanges,
        changedByUserId: args.userId,
        source: "manual",
      });
    }

    for (const peer of peers) {
      if (peer._id === partner?._id) continue;
      if (peer.linkedReviewId === args.reviewId || (partner && peer.linkedReviewId === partner._id)) {
        await ctx.db.patch(peer._id, { linkedReviewId: undefined, updatedAt: now });
      }
    }

    if (partner) {
      await ctx.db.patch(partner._id, {
        ...(isAssessment ? { ...cleanUpdates, ...selfReportStamp } : {}),
        userId: args.secondStewardId,
        linkedReviewId: args.reviewId,
        ...assessmentStamp,
        updatedAt: now,
      });
      await ctx.db.patch(args.reviewId, { linkedReviewId: partner._id });
    } else {
      const secondReviewId = await ctx.db.insert("reviews", {
        userId: args.secondStewardId,
        reportId: review.reportId,
        incidentDescription:
          updates.incidentDescription ?? review.incidentDescription,
        reviewNotes: updates.reviewNotes ?? review.reviewNotes,
        candidateForStandardization: updates.candidateForStandardization,
        recommendedPenalty: updates.recommendedPenalty,
        atFaultDriverId: updates.atFaultDriverId,
        assessedReportedDriverId: isAssessment
          ? report.reportedDriverId
          : review.assessedReportedDriverId,
        isNoDriverAtFault: updates.isNoDriverAtFault,
        videoTimestamp: updates.videoTimestamp,
        isSelfReport: updates.isSelfReport,
        ...selfReportStamp,
        isAdjusted: updates.isAdjusted,
        adjustedReason: updates.adjustedReason,
        linkedReviewId: args.reviewId,
        reviewDate: isAssessment ? now : review.reviewDate,
        createdAt: review.createdAt,
        updatedAt: Date.now(),
      });

      await ctx.db.patch(args.reviewId, { linkedReviewId: secondReviewId });
    }

    if (updates.videoTimestamp) {
      await ctx.db.patch(review.reportId, {
        videoTimestamp: updates.videoTimestamp,
      });
    }

    await maybeMarkReportReviewed(ctx, report);

    return args.reviewId;
  },
});

export const remove = protectedMutation("currentUserId")({
  args: { currentUserId: v.id("users"), reviewId: v.id("reviews") },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.currentUserId, ["steward", "head_steward", "league_manager"]);
    const review = await ctx.db.get(args.reviewId);
    if (!review) {
      throw new Error("Review not found");
    }
    if (review.userId !== args.currentUserId) {
      await requireExactRole(ctx, args.currentUserId, ["head_steward", "league_manager"]);
    }

    // Check if the report is finalized
    const report = await ctx.db.get(review.reportId);
    if (report?.isFinalized) {
      throw new UserFacingError("Cannot delete review for a finalized report");
    }

    await ctx.db.delete(args.reviewId);
  },
});

export const getStats = query({
  args: { userId: v.optional(v.id("users")) },
  handler: async (ctx, args) => {
    requireStaff(ctx);
    let reviews;

    if (args.userId) {
      reviews = await ctx.db
        .query("reviews")
        .withIndex("by_user", (q) => q.eq("userId", args.userId!))
        .collect();
    } else {
      reviews = await ctx.db.query("reviews").collect();
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayTimestamp = today.getTime();

    return {
      total: reviews.length,
      today: reviews.filter((r) => r.reviewDate >= todayTimestamp).length,
    };
  },
});

export const migrateSecondStewardToLinkedReviews = internalMutation({
  args: {},
  handler: async (ctx) => {
    const reviews = await ctx.db.query("reviews").collect();

    for (const review of reviews) {
      const reviewDoc = review as any;

      if (reviewDoc.secondStewardId && !reviewDoc.linkedReviewId) {
        const now = Date.now();

        const primaryReviewId = await ctx.db.insert("reviews", {
          userId: reviewDoc.userId,
          reportId: reviewDoc.reportId,
          incidentDescription: reviewDoc.incidentDescription,
          reviewNotes: reviewDoc.reviewNotes,
          candidateForStandardization: reviewDoc.candidateForStandardization,
          recommendedPenalty: reviewDoc.recommendedPenalty,
          videoTimestamp: reviewDoc.videoTimestamp,
          reviewDate: reviewDoc.reviewDate,
          createdAt: reviewDoc.createdAt,
          updatedAt: now,
        });

        const secondReviewId = await ctx.db.insert("reviews", {
          userId: reviewDoc.secondStewardId,
          reportId: reviewDoc.reportId,
          incidentDescription: reviewDoc.incidentDescription,
          reviewNotes: reviewDoc.reviewNotes,
          candidateForStandardization: reviewDoc.candidateForStandardization,
          recommendedPenalty: reviewDoc.recommendedPenalty,
          videoTimestamp: reviewDoc.videoTimestamp,
          linkedReviewId: primaryReviewId,
          reviewDate: reviewDoc.reviewDate,
          createdAt: reviewDoc.createdAt,
          updatedAt: now,
        });

        await ctx.db.patch(primaryReviewId, { linkedReviewId: secondReviewId });

        await ctx.db.delete(review._id);
      }
    }

    return { success: true, migrated: reviews.length };
  },
});

export const search = query({
  args: {
    searchQuery: v.optional(v.string()),
    seriesId: v.optional(v.id("series")),
    userId: v.optional(v.id("users")),
    candidateForStandardization: v.optional(v.boolean()),
    startDate: v.optional(v.number()),
    endDate: v.optional(v.number()),
    limit: v.number(),
    offset: v.number(),
  },
  handler: async (ctx, args) => {
    requireStaff(ctx);
    let reviews = await ctx.db.query("reviews").order("desc").collect();

    const populatedReviews = await Promise.all(
      reviews.map(async (review) => {
        const [user, report, linkedReview] = await Promise.all([
          ctx.db.get(review.userId),
          ctx.db.get(review.reportId),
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

        return {
          ...review,
          reviewer: publicUser(user),
          report: report ? publicReport(report) : null,
          linkedReview: linkedReviewWithReviewer,
        };
      }),
    );

    let filteredReviews = populatedReviews;

    if (args.searchQuery) {
      const query = args.searchQuery.toLowerCase();
      filteredReviews = filteredReviews.filter((review) =>
        review.incidentDescription.toLowerCase().includes(query) ||
        review.reviewNotes.toLowerCase().includes(query),
      );
    }

    if (args.seriesId) {
      filteredReviews = await Promise.all(
        filteredReviews.map(async (review) => {
          const report = review.report;
          if (!report) return false;
          const event = await ctx.db.get(report.eventId);
          return event?.seriesId === args.seriesId;
        }),
      ).then((results) => filteredReviews.filter((_, i) => results[i]));
    }

    if (args.userId) {
      filteredReviews = filteredReviews.filter(
        (review) => review.userId === args.userId,
      );
    }

    if (args.candidateForStandardization !== undefined) {
      filteredReviews = filteredReviews.filter(
        (review) =>
          Boolean(review.candidateForStandardization) ===
          args.candidateForStandardization,
      );
    }

    if (args.startDate) {
      filteredReviews = filteredReviews.filter(
        (review) => review.createdAt >= args.startDate!,
      );
    }

    if (args.endDate) {
      filteredReviews = filteredReviews.filter(
        (review) => review.createdAt <= args.endDate!,
      );
    }

    const paginatedReviews = filteredReviews.slice(
      args.offset,
      args.offset + args.limit,
    );

    const reviewsWithFullDetails = await Promise.all(
      paginatedReviews.map(async (review) => {
        const event = review.report
          ? await ctx.db.get(review.report.eventId)
          : null;
        const series = event ? await ctx.db.get(event.seriesId) : null;
        const race = review.report
          ? await ctx.db.get(review.report.raceId)
          : null;
        const atFaultDriver =
          review.report && review.report.atFaultDriverId
            ? await ctx.db.get(review.report.atFaultDriverId)
            : null;
        const reportingDriver =
          review.report && review.report.reportingDriverId
            ? await ctx.db.get(review.report.reportingDriverId)
            : null;

        return {
          ...review,
          event,
          series,
          race,
          atFaultDriver,
          reportingDriver,
        };
      }),
    );

    return reviewsWithFullDetails;
  },
});

export const searchCount = query({
  args: {
    searchQuery: v.optional(v.string()),
    seriesId: v.optional(v.id("series")),
    userId: v.optional(v.id("users")),
    candidateForStandardization: v.optional(v.boolean()),
    startDate: v.optional(v.number()),
    endDate: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireStaff(ctx);
    let reviews = await ctx.db.query("reviews").collect();

    if (args.searchQuery) {
      const query = args.searchQuery.toLowerCase();
      reviews = reviews.filter(
        (review) =>
          review.incidentDescription.toLowerCase().includes(query) ||
          review.reviewNotes.toLowerCase().includes(query),
      );
    }

    if (args.seriesId) {
      reviews = await Promise.all(
        reviews.map(async (review) => {
          const report = await ctx.db.get(review.reportId);
          const event = report ? await ctx.db.get(report.eventId) : null;
          return event?.seriesId === args.seriesId;
        }),
      ).then((results) => reviews.filter((_, i) => results[i]));
    }

    if (args.userId) {
      reviews = reviews.filter((review) => review.userId === args.userId);
    }

    if (args.candidateForStandardization !== undefined) {
      reviews = reviews.filter(
        (review) =>
          Boolean(review.candidateForStandardization) ===
          args.candidateForStandardization,
      );
    }

    if (args.startDate) {
      reviews = reviews.filter((review) => review.createdAt >= args.startDate!);
    }

    if (args.endDate) {
      reviews = reviews.filter((review) => review.createdAt <= args.endDate!);
    }

    return reviews.length;
  },
});

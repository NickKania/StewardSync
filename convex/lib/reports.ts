import type { QueryCtx, MutationCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { validateAtFaultDriverForReport } from "./reportValidation";

export { getReportingWindow } from "./reportingWindow";

type ReportParticipants = Pick<Doc<"reports">, "reportingUserId" | "reportingDriverId" | "reportedDriverId">;

export const REVIEWER_ROLES = ["steward", "head_steward", "league_manager"];

export async function validateReviewDriver(
  ctx: QueryCtx,
  report: Pick<Doc<"reports">, "eventId">,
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

export async function validateSecondSteward(
  ctx: QueryCtx,
  report: ReportParticipants,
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

export async function checkUserDriverConflict(
  ctx: QueryCtx,
  userId: Id<"users">,
  report: ReportParticipants
): Promise<{
  hasConflict: boolean;
  conflictType: "reporting_user" | "reporting_driver" | "reported_driver" | null;
  driverName?: string;
}> {
  const userIdStr = String(userId);

  if (report.reportingUserId && String(report.reportingUserId) === userIdStr) {
    return {
      hasConflict: true,
      conflictType: "reporting_user",
    };
  }

  if (report.reportingDriverId) {
    const reportingDriver = await ctx.db.get(report.reportingDriverId);
    if (reportingDriver?.userId && String(reportingDriver.userId) === userIdStr) {
      return {
        hasConflict: true,
        conflictType: "reporting_driver",
        driverName: reportingDriver.driverName,
      };
    }
  }

  const driversLinkedToUser = await ctx.db
    .query("drivers")
    .withIndex("by_user_id", (q) => q.eq("userId", userId))
    .collect();

  const driver = driversLinkedToUser.find((d) => String(d._id) === String(report.reportedDriverId));
  if (driver) {
    return {
      hasConflict: true,
      conflictType: "reported_driver",
      driverName: driver.driverName,
    };
  }

  return { hasConflict: false, conflictType: null };
}

/**
 * Whether a review assessed the report's current reported driver. Used only
 * to pick accurate latest-review defaults; all reviews still count toward
 * readiness. Reviews created before reported-driver edits existed have no
 * assessedReportedDriverId; reports.update backfills that provenance with
 * the previous driver when the target changes, so a missing value means the
 * target has not changed since the review was written.
 */
export function isReviewForCurrentTarget(
  review: { assessedReportedDriverId?: unknown },
  report: { reportedDriverId: unknown },
): boolean {
  return (
    review.assessedReportedDriverId === undefined ||
    String(review.assessedReportedDriverId) === String(report.reportedDriverId)
  );
}

export function latestReviewForCurrentTarget(
  reviews: Doc<"reviews">[],
  report: { reportedDriverId: unknown },
): Doc<"reviews"> | null {
  const current = reviews.filter((review) =>
    isReviewForCurrentTarget(review, report),
  );
  if (current.length === 0) return null;
  return current.reduce((latest, review) => {
    const latestDate = latest.reviewDate || latest.createdAt || 0;
    const currentDate = review.reviewDate || review.createdAt || 0;
    return currentDate > latestDate ? review : latest;
  });
}

/**
 * Marks a report as reviewed once it has at least two reviews. Correcting
 * the reported driver does not invalidate existing reviews, so all reviews
 * count. Returns the review count.
 */
export async function maybeMarkReportReviewed(
  ctx: MutationCtx,
  report: Doc<"reports">,
): Promise<number> {
  const reviews = await ctx.db
    .query("reviews")
    .withIndex("by_report", (q) => q.eq("reportId", report._id))
    .collect();
  if (
    reviews.length >= 2 &&
    report.status !== "reviewed" &&
    report.status !== "finalized"
  ) {
    await ctx.db.patch(report._id, {
      status: "reviewed",
      updatedAt: Date.now(),
    });
  }
  return reviews.length;
}

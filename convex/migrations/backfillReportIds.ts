import { internalMutation } from "../_generated/server";
import { v } from "convex/values";
import { reportCounter } from "../reportCounter";

/**
 * Backfills sequential reportId to all existing reports.
 * Reports are processed in order of creation (oldest first).
 * Returns the highest reportId assigned.
 */
export const backfillReportIds = internalMutation({
  args: {},
  handler: async (ctx) => {
    const reports = await ctx.db
      .query("reports")
      .order("asc")
      .collect();

    if (reports.length === 0) {
      console.log("[MIGRATION] No reports found to backfill");
      return { success: true, highestReportId: 0, count: 0 };
    }

    let reportId = 1;
    let patched = 0;

    for (const report of reports) {
      if (report.reportId !== undefined) {
        console.log(
          `[MIGRATION] Report ${report._id} already has reportId ${report.reportId}, skipping`,
        );
        if (report.reportId && report.reportId > reportId - 1) {
          reportId = report.reportId + 1;
        }
        continue;
      }

      await ctx.db.patch(report._id, {
        reportId,
      });

      console.log(`[MIGRATION] Assigned reportId ${reportId} to report ${report._id}`);
      reportId++;
      patched++;
    }

    const highestReportId = reportId - 1;
    console.log(
      `[MIGRATION] Backfill complete: ${patched} reports updated, highest reportId: ${highestReportId}`,
    );

    return {
      success: true,
      highestReportId,
      count: patched,
    };
  },
});

/**
 * Initializes the sharded counter to the correct value.
 * Run after backfillReportIds to default to the highest assigned reportId.
 */
export const initializeCounter = internalMutation({
  args: {
    targetValue: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const currentCount = await reportCounter.count(ctx, "reportId");
    console.log(`[MIGRATION] Current counter value: ${currentCount}`);

    let targetValue = args.targetValue;

    if (targetValue === undefined) {
      const reports = await ctx.db.query("reports").collect();
      const maxReportId = reports.reduce((max, r) => {
        if (r.reportId && r.reportId > max) {
          return r.reportId;
        }
        return max;
      }, 0);

      targetValue = maxReportId;
      console.log(`[MIGRATION] Highest reportId found: ${maxReportId}`);
    }

    if (currentCount === targetValue) {
      console.log(
        `[MIGRATION] Counter already at target value ${targetValue}, skipping`,
      );
      return { success: true, previousValue: currentCount, newValue: currentCount };
    }

    // Use add() to set counter to target value
    // Note: add() increments by amount, so we add (targetValue - currentCount)
    const incrementAmount = targetValue - currentCount;
    await reportCounter.add(ctx, "reportId", incrementAmount);

    const newValue = await reportCounter.count(ctx, "reportId");
    console.log(
      `[MIGRATION] Counter initialized: ${currentCount} → ${newValue} (incremented by ${incrementAmount})`,
    );

    return {
      success: true,
      previousValue: currentCount,
      newValue,
    };
  },
});

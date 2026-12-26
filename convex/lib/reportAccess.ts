import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { hasMinimumRole } from "./auth";
import { UserFacingError } from "./errors";
import { publicReport } from "./selfReportEvidence";

type Viewer = { actor: { userId: Id<"users">; role: string } };

export function isStaff(ctx: Viewer): boolean {
  return hasMinimumRole(ctx.actor.role, "steward");
}

export function requireStaff(ctx: Viewer): void {
  if (!isStaff(ctx)) throw new UserFacingError("Staff access required");
}

/** Resolve linked drivers once per query, before pagination or report hydration. */
export async function reportVisibility(ctx: QueryCtx & Viewer) {
  if (isStaff(ctx)) return () => true;
  const { userId } = ctx.actor;
  const drivers = await ctx.db.query("drivers")
    .withIndex("by_user_id", q => q.eq("userId", userId)).collect();
  const ids = new Set(drivers.map(d => d._id));
  return (report: Doc<"reports">) => driverCanViewReport(report, userId, ids);
}

export function driverCanViewReport(
  report: Doc<"reports">, userId: Id<"users">, drivers: ReadonlySet<Id<"drivers">>,
): boolean {
  if (report.reportingUserId === userId) return true;
  // Legacy reports recorded only the filing driver.
  if (!report.reportingUserId && report.reportingDriverId && drivers.has(report.reportingDriverId)) return true;
  return report.status === "finalized" &&
    [report.reportingDriverId, report.reportedDriverId, report.atFaultDriverId].some(id => id && drivers.has(id));
}

export function visibleReport(ctx: Viewer, report: Doc<"reports">) {
  const safe = publicReport(report);
  if (isStaff(ctx)) return safe;
  const { officialNotes, editedBy, finalizedBy, ...driverReport } = safe;
  return driverReport;
}

export function publicUser(user: Doc<"users"> | null) {
  if (!user) return null;
  const { _id, name, officialName, avatarUrl } = user;
  return { _id, name, officialName, avatarUrl };
}

export function publicDriver(driver: Doc<"drivers"> | null, staff: boolean) {
  if (!driver) return null;
  const { _id, driverNumber, driverName, officialName, driverClassId, championshipId, userId } = driver;
  return { _id, driverNumber, driverName, officialName, driverClassId, championshipId, ...(staff ? { userId } : {}) };
}

// Some historical penalty references are untyped strings. Never hydrate an
// unrelated document through a malformed reference in a response.
export async function getPenalty(ctx: QueryCtx, value: string | undefined) {
  const id = value && ctx.db.normalizeId("penalties", value);
  return id ? ctx.db.get(id) : null;
}

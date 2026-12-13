import { v, type Infer } from "convex/values";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { AGENT_ROLES, isRoleAtLeast, type AgentReadScope, type AgentRole } from "./lib/agentTokens";
import { UserFacingError } from "./lib/errors";
import { getDriverDisplayName } from "./lib/formatting";
import { getEffectiveLicensePoints, getSeriesLicensePointTotals } from "./lib/penalties";
import { cacheQueryDocuments } from "./lib/queryCache";

const roleValidator = v.union(...AGENT_ROLES.map((role) => v.literal(role)));
const actor = { userId: v.id("users"), effectiveRole: roleValidator, scopes: v.array(v.string()) };
const actorValidator = v.object(actor);
type Actor = Infer<typeof actorValidator>;
type Report = Doc<"reports">;
type Get = ReturnType<typeof cacheQueryDocuments>;
const str = v.optional(v.string());
const bool = v.optional(v.boolean());
const limit = v.optional(v.number());
const filters = { seriesId: str, eventId: str };
const page = { limit, offset: v.optional(v.number()), search: str };

function requireAccess(a: Actor, scope: AgentReadScope, minimum: AgentRole = "driver") {
  if (!a.scopes.includes(scope) || !isRoleAtLeast(a.effectiveRole, minimum))
    throw new UserFacingError("Insufficient permissions.");
}

function normalize<T extends TableNames>(ctx: QueryCtx, table: T, raw: string): Id<T> {
  const id = ctx.db.normalizeId(table, raw);
  if (!id)
    throw new UserFacingError(
      "Invalid " +
        (table === "series" ? table : table === "penalties" ? "penalty" : table.slice(0, -1)) +
        " ID",
    );
  return id;
}

function optionalId<T extends TableNames>(ctx: QueryCtx, table: T, raw?: string) {
  return raw === undefined ? undefined : normalize(ctx, table, raw);
}

function linked(ctx: QueryCtx, a: Actor) {
  return ctx.db
    .query("drivers")
    .withIndex("by_user_id", (q) => q.eq("userId", a.userId))
    .collect();
}

async function visibility(ctx: QueryCtx, a: Actor) {
  const staff = a.effectiveRole !== "driver";
  const own = staff ? [] : await linked(ctx, a);
  const drivers = new Set(own.map((d) => d._id));
  const series = new Set(own.map((d) => d.championshipId));
  return {
    series: (id: Id<"series">) => staff || series.has(id),
    report: (r: Report) =>
      staff ||
      r.status === "finalized" ||
      r.reportingUserId === a.userId ||
      [r.reportingDriverId, r.reportedDriverId, r.atFaultDriverId].some((id) => id && drivers.has(id)),
  };
}

function take(n?: number, fallback = 50) {
  return Math.max(1, Math.min(fallback * 4, Math.floor(n ?? fallback)));
}

function paginate<T>(rows: T[], args: { limit?: number; offset?: number }) {
  const offset = Math.max(0, Math.floor(args.offset ?? 0));
  const limit = take(args.limit, 25);
  return {
    rows: rows.slice(offset, offset + limit),
    meta: { total: rows.length, offset, limit, hasMore: offset + limit < rows.length },
  };
}

function matches(search: string | undefined, ...values: (string | number | undefined)[]) {
  const term = search?.trim().toLowerCase();
  return !term || values.some((value) => value !== undefined && String(value).toLowerCase().includes(term));
}

function counts(rows: Report[]) {
  const result = { pending: 0, reviewed: 0, finalized: 0, rejected: 0, total: rows.length };
  for (const r of rows) result[r.status]++;
  return result;
}

function session(race: Doc<"races">) {
  return race.sessionName?.trim() || "Race " + race.raceNumber;
}

async function visibleSeries(ctx: QueryCtx, a: Actor, activeOnly?: boolean) {
  const allowed = await visibility(ctx, a);
  return (await ctx.db.query("series").collect()).filter(
    (s) => allowed.series(s._id) && (!activeOnly || s.isActive !== false),
  );
}

export const listSeries = internalQuery({
  args: { ...actor, activeOnly: bool },
  handler: async (ctx, a) => {
    requireAccess(a, "read:series");
    return visibleSeries(ctx, a, a.activeOnly);
  },
});

export const getSeriesDetails = internalQuery({
  args: { ...actor, seriesId: v.string() },
  handler: async (ctx, a) => {
    requireAccess(a, "read:series");
    const id = normalize(ctx, "series", a.seriesId);
    const series = await ctx.db.get(id);
    if (!series || !(await visibility(ctx, a)).series(id)) throw new UserFacingError("Series not found.");
    const [driverClasses, penalties, definitions, events, drivers] = await Promise.all([
      ctx.db
        .query("driverClasses")
        .withIndex("by_series", (q) => q.eq("seriesId", id))
        .collect(),
      ctx.db
        .query("penalties")
        .withIndex("by_series", (q) => q.eq("seriesId", id))
        .collect(),
      ctx.db
        .query("seriesPenalties")
        .withIndex("by_series", (q) => q.eq("seriesId", id))
        .collect(),
      ctx.db
        .query("events")
        .withIndex("by_series", (q) => q.eq("seriesId", id))
        .collect(),
      ctx.db
        .query("drivers")
        .withIndex("by_championship", (q) => q.eq("championshipId", id))
        .collect(),
    ]);
    const seriesPenalties = await Promise.all(
      definitions.map(async (p) => ({
        ...p,
        thresholds: await ctx.db
          .query("seriesPenaltyThresholds")
          .withIndex("by_series_penalty", (q) => q.eq("seriesPenaltyId", p._id))
          .collect(),
      })),
    );
    return {
      series,
      driverClasses,
      penalties,
      seriesPenalties,
      eventCount: events.length,
      driverCount: drivers.length,
    };
  },
});

export const listEvents = internalQuery({
  args: { ...actor, seriesId: str, activeSeriesOnly: bool, limit },
  handler: async (ctx, a) => {
    requireAccess(a, "read:events");
    const id = optionalId(ctx, "series", a.seriesId);
    const series = new Map((await visibleSeries(ctx, a, a.activeSeriesOnly)).map((s) => [s._id, s.name]));
    const events = id
      ? await ctx.db
          .query("events")
          .withIndex("by_series", (q) => q.eq("seriesId", id))
          .collect()
      : await ctx.db.query("events").collect();
    return Promise.all(
      events
        .filter((e) => series.has(e.seriesId))
        .sort((x, y) => y.eventDate - x.eventDate)
        .slice(0, take(a.limit))
        .map(async (e) => ({
          ...e,
          seriesName: series.get(e.seriesId),
          raceCount: (
            await ctx.db
              .query("races")
              .withIndex("by_event", (q) => q.eq("eventId", e._id))
              .collect()
          ).length,
        })),
    );
  },
});

export const getEventDetails = internalQuery({
  args: { ...actor, eventId: v.string() },
  handler: async (ctx, a) => {
    requireAccess(a, "read:events");
    const id = normalize(ctx, "events", a.eventId);
    const event = await ctx.db.get(id);
    const allowed = await visibility(ctx, a);
    if (!event || !allowed.series(event.seriesId)) throw new UserFacingError("Event not found.");
    const series = await ctx.db.get(event.seriesId);
    const races = await ctx.db
      .query("races")
      .withIndex("by_event", (q) => q.eq("eventId", id))
      .collect();
    const reports = await ctx.db
      .query("reports")
      .withIndex("by_event", (q) => q.eq("eventId", id))
      .collect();
    return {
      event,
      series: series && { _id: series._id, name: series.name },
      races: races
        .sort((x, y) => x.raceNumber - y.raceNumber)
        .map((r) => ({ ...r, sessionName: session(r) })),
      reportStatusCounts: counts(reports.filter(allowed.report)),
    };
  },
});

export const verifyStatisticsEvent = internalQuery({
  args: { ...actor, eventId: v.string() },
  handler: async (ctx, a) => {
    requireAccess(a, "read:statistics", "steward");
    const id = normalize(ctx, "events", a.eventId);
    if (!(await ctx.db.get(id))) throw new UserFacingError("Event not found.");
    return id;
  },
});

async function display(get: Get, d: Doc<"drivers">) {
  return getDriverDisplayName(d, d.userId ? ((await get(d.userId)) ?? undefined) : undefined);
}

async function driverSummary(get: Get, id?: Id<"drivers">) {
  const d = id && (await get(id));
  return d ? { _id: d._id, driverNumber: d.driverNumber, displayName: await display(get, d) } : null;
}

export const listDrivers = internalQuery({
  args: { ...actor, seriesId: str, search: str, activeOnly: bool, limit },
  handler: async (ctx, a) => {
    requireAccess(a, "read:drivers");
    const id = optionalId(ctx, "series", a.seriesId);
    const drivers =
      a.effectiveRole === "driver"
        ? await linked(ctx, a)
        : id
          ? await ctx.db
              .query("drivers")
              .withIndex("by_championship", (q) => q.eq("championshipId", id))
              .collect()
          : await ctx.db.query("drivers").collect();
    const get = cacheQueryDocuments(ctx.db);
    return Promise.all(
      drivers
        .filter(
          (d) =>
            (!id || d.championshipId === id) &&
            (!a.activeOnly || d.isActive !== false) &&
            matches(a.search, d.driverName, d.officialName, d.username, d.driverNumber),
        )
        .slice(0, take(a.limit))
        .map(async (d) => ({
          _id: d._id,
          driverName: d.driverName,
          driverNumber: d.driverNumber,
          isActive: d.isActive ?? true,
          displayName: await display(get, d),
          driverClassName: d.driverClassId ? (await get(d.driverClassId))?.displayName : null,
          seriesId: d.championshipId,
          seriesName: d.championshipId ? (await get(d.championshipId))?.name : null,
        })),
    );
  },
});

async function penaltyInfo(get: Get, p: Doc<"driverSeriesPenalties"> | Doc<"raceBanReviews">) {
  return {
    seriesPenaltyName: (await get(p.seriesPenaltyId))?.penaltyName,
    threshold: (await get(p.seriesPenaltyThresholdId))?.threshold,
  };
}

function penalty(ctx: QueryCtx, get: Get, raw?: string) {
  const id = raw && ctx.db.normalizeId("penalties", raw);
  return id ? get(id) : null;
}

export const getDriverProfile = internalQuery({
  args: { ...actor, driverId: v.string() },
  handler: async (ctx, a) => {
    requireAccess(a, "read:drivers");
    const id = normalize(ctx, "drivers", a.driverId);
    const get = cacheQueryDocuments(ctx.db);
    const driver = await get(id);
    if (!driver || (a.effectiveRole === "driver" && driver.userId !== a.userId))
      throw new UserFacingError("Driver not found.");
    const [filed, against, fault, assigned] = await Promise.all([
      ctx.db
        .query("reports")
        .withIndex("by_reporting_driver", (q) => q.eq("reportingDriverId", id))
        .collect(),
      ctx.db
        .query("reports")
        .withIndex("by_reported_driver", (q) => q.eq("reportedDriverId", id))
        .collect(),
      ctx.db
        .query("reports")
        .withIndex("by_at_fault_driver", (q) => q.eq("atFaultDriverId", id))
        .collect(),
      ctx.db
        .query("driverSeriesPenalties")
        .withIndex("by_driver_and_series", (q) => q.eq("driverId", id))
        .collect(),
    ]);
    const atFault = [
      ...fault,
      ...against.filter((r) => !r.atFaultDriverId && r.status === "finalized"),
    ].filter((r) => !r.isNoDriverAtFault);
    const history = await Promise.all(
      atFault
        .filter((r) => r.status === "finalized")
        .sort((x, y) => y.reportDate - x.reportDate)
        .map(async (r) => {
          const appliedPenalty = await penalty(ctx, get, r.appliedPenalty);
          return {
            _id: r._id,
            reportId: r.reportId,
            reportDate: r.reportDate,
            eventId: r.eventId,
            appliedPenalty,
            licensePoints: getEffectiveLicensePoints(appliedPenalty, r.isSelfReport),
          };
        }),
    );
    const { note, ...publicDriver } = driver;
    return {
      driver: a.effectiveRole === "driver" ? publicDriver : driver,
      displayName: await display(get, driver),
      driverClass: driver.driverClassId ? await get(driver.driverClassId) : null,
      series: driver.championshipId ? await get(driver.championshipId) : null,
      stats: {
        reportsFiled: filed.length,
        reportedAgainst: against.length,
        atFaultCount: atFault.length,
        finalizedAtFaultCount: history.length,
        totalLicensePoints: history.reduce((sum, r) => sum + r.licensePoints, 0),
      },
      assignedSeriesPenalties: await Promise.all(
        assigned.map(async (p) => ({ ...p, ...(await penaltyInfo(get, p)) })),
      ),
      recentPenaltyHistory: history.slice(0, 20),
    };
  },
});

async function reportsFor(
  ctx: QueryCtx,
  a: { seriesId?: string; eventId?: string; raceId?: string; status?: Report["status"] },
) {
  const series = optionalId(ctx, "series", a.seriesId);
  const event = optionalId(ctx, "events", a.eventId);
  const race = optionalId(ctx, "races", a.raceId);
  const byEvent = (id: Id<"events">) =>
    ctx.db
      .query("reports")
      .withIndex("by_event", (q) => q.eq("eventId", id))
      .collect();
  if (event && series && (await ctx.db.get(event))?.seriesId !== series) return [];
  if (event) return byEvent(event);
  if (series) {
    const events = await ctx.db
      .query("events")
      .withIndex("by_series", (q) => q.eq("seriesId", series))
      .collect();
    return (await Promise.all(events.map((e) => byEvent(e._id)))).flat();
  }
  if (race)
    return ctx.db
      .query("reports")
      .withIndex("by_race", (q) => q.eq("raceId", race))
      .collect();
  const { status } = a;
  if (status)
    return ctx.db
      .query("reports")
      .withIndex("by_status", (q) => q.eq("status", status))
      .collect();
  return ctx.db.query("reports").collect();
}

async function summary(ctx: QueryCtx, get: Get, r: Report) {
  const event = await get(r.eventId);
  const race = await get(r.raceId);
  return {
    _id: r._id,
    reportId: r.reportId,
    status: r.status,
    isFinalized: r.isFinalized,
    reportDate: r.reportDate,
    seriesId: event?.seriesId,
    seriesName: event && (await get(event.seriesId))?.name,
    eventId: r.eventId,
    trackName: event?.trackName,
    eventNumber: event?.eventNumber,
    raceId: r.raceId,
    raceName: race && session(race),
    lap: r.lap,
    turn: r.turn,
    description: r.description,
    reportingDriver: await driverSummary(get, r.reportingDriverId),
    reportedDriver: await driverSummary(get, r.reportedDriverId),
    atFaultDriver: await driverSummary(get, r.atFaultDriverId),
    isNoDriverAtFault: r.isNoDriverAtFault ?? false,
    isSelfReport: r.isSelfReport ?? false,
    isStewardReported: r.isStewardReported ?? false,
    appliedPenaltyName: (await penalty(ctx, get, r.appliedPenalty))?.name ?? null,
    finalDecision: r.finalDecision,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export const listReports = internalQuery({
  args: {
    ...actor,
    ...filters,
    ...page,
    raceId: str,
    status: v.optional(
      v.union(v.literal("pending"), v.literal("reviewed"), v.literal("finalized"), v.literal("rejected")),
    ),
    driverId: str,
    isSelfReport: bool,
  },
  handler: async (ctx, a) => {
    requireAccess(a, "read:reports");
    const driver = optionalId(ctx, "drivers", a.driverId);
    const allowed = await visibility(ctx, a);
    const reports = (await reportsFor(ctx, a))
      .filter(
        (r) =>
          allowed.report(r) &&
          (!a.raceId || r.raceId === a.raceId) &&
          (!a.status || a.status === r.status) &&
          (!driver || [r.reportingDriverId, r.reportedDriverId, r.atFaultDriverId].includes(driver)) &&
          (a.isSelfReport === undefined || a.isSelfReport === !!r.isSelfReport) &&
          (matches(a.search, r.description, r.turn, r.lap, r.finalDecision) ||
            Number(a.search) === r.reportId),
      )
      .sort((x, y) => y.reportDate - x.reportDate);
    const { rows, meta } = paginate(reports, a);
    const get = cacheQueryDocuments(ctx.db);
    return { ...meta, reports: await Promise.all(rows.map((r) => summary(ctx, get, r))) };
  },
});

async function reviewDetails(ctx: QueryCtx, get: Get, r: Doc<"reviews">) {
  const steward = await get(r.userId);
  const report = await get(r.reportId);
  return {
    ...r,
    stewardName: steward?.officialName || steward?.name,
    recommendedPenaltyName: (await penalty(ctx, get, r.recommendedPenalty))?.name ?? null,
    atFaultDriverName: (await driverSummary(get, r.atFaultDriverId))?.displayName ?? null,
    report: report && {
      reportId: report.reportId,
      status: report.status,
      trackName: (await get(report.eventId))?.trackName,
      lap: report.lap,
      turn: report.turn,
    },
  };
}

export const getReportDetails = internalQuery({
  args: { ...actor, id: str, reportId: v.optional(v.number()), includeHistory: bool },
  handler: async (ctx, a) => {
    requireAccess(a, "read:reports");
    if (a.id === undefined && a.reportId === undefined) throw new UserFacingError("Provide id or reportId.");
    const get = cacheQueryDocuments(ctx.db);
    const r =
      a.id !== undefined
        ? await get(normalize(ctx, "reports", a.id))
        : await ctx.db
            .query("reports")
            .withIndex("by_reportId", (q) => q.eq("reportId", a.reportId))
            .unique();
    if (!r || !(await visibility(ctx, a)).report(r)) throw new UserFacingError("Report not found.");
    const staff = a.effectiveRole !== "driver";
    const reviews =
      staff && a.scopes.includes("read:reviews")
        ? await ctx.db
            .query("reviews")
            .withIndex("by_report", (q) => q.eq("reportId", r._id))
            .collect()
        : null;
    const changeHistory =
      staff && a.includeHistory
        ? await ctx.db
            .query("changeHistory")
            .withIndex("by_entity", (q) => q.eq("tableName", "reports").eq("documentId", r._id))
            .collect()
        : null;
    return {
      ...(staff
        ? r
        : { videoLink: r.videoLink, videoTimestamp: r.videoTimestamp, finalizedAt: r.finalizedAt }),
      ...(await summary(ctx, get, r)),
      appliedPenalty: await penalty(ctx, get, r.appliedPenalty),
      ...(changeHistory && { changeHistory }),
      ...(reviews && {
        reviews: await Promise.all(reviews.map((review) => reviewDetails(ctx, get, review))),
      }),
    };
  },
});

export const getReportQueueSummary = internalQuery({
  args: { ...actor, ...filters },
  handler: async (ctx, a) => {
    requireAccess(a, "read:reports", "steward");
    const result = counts(await reportsFor(ctx, a));
    return { ...result, readyForFinalization: result.reviewed };
  },
});

async function reviewsFor(
  ctx: QueryCtx,
  a: { seriesId?: string; eventId?: string; reportId?: string; stewardUserId?: string },
) {
  const report = optionalId(ctx, "reports", a.reportId);
  const user = optionalId(ctx, "users", a.stewardUserId);
  const byReport = (id: Id<"reports">) =>
    ctx.db
      .query("reviews")
      .withIndex("by_report", (q) => q.eq("reportId", id))
      .collect();
  if (a.seriesId !== undefined || a.eventId !== undefined) {
    const reports = (await reportsFor(ctx, a)).filter((r) => !report || report === r._id);
    return (await Promise.all(reports.map((r) => byReport(r._id)))).flat();
  }
  if (report) return byReport(report);
  if (user)
    return ctx.db
      .query("reviews")
      .withIndex("by_user", (q) => q.eq("userId", user))
      .collect();
  return ctx.db.query("reviews").collect();
}

export const listReviews = internalQuery({
  args: {
    ...actor,
    ...filters,
    ...page,
    reportId: str,
    stewardUserId: str,
    candidateForStandardization: bool,
    recommendedPenalty: str,
  },
  handler: async (ctx, a) => {
    requireAccess(a, "read:reviews", "steward");
    const recommended = optionalId(ctx, "penalties", a.recommendedPenalty);
    const reviews = (await reviewsFor(ctx, a))
      .filter(
        (r) =>
          (!a.stewardUserId || r.userId === a.stewardUserId) &&
          (a.candidateForStandardization === undefined ||
            !!r.candidateForStandardization === a.candidateForStandardization) &&
          (recommended === undefined || r.recommendedPenalty === recommended) &&
          matches(a.search, r.incidentDescription, r.reviewNotes, r.adjustedReason),
      )
      .sort((x, y) => y.reviewDate - x.reviewDate);
    const { rows, meta } = paginate(reviews, a);
    const get = cacheQueryDocuments(ctx.db);
    return { ...meta, reviews: await Promise.all(rows.map((r) => reviewDetails(ctx, get, r))) };
  },
});

export const getReviewStatistics = internalQuery({
  args: { ...actor, ...filters },
  handler: async (ctx, a) => {
    requireAccess(a, "read:reviews", "steward");
    const reviews = await reviewsFor(ctx, a);
    const groups = new Map<Id<"users">, { reviewCount: number; standardizationCandidates: number }>();
    for (const r of reviews) {
      const group = groups.get(r.userId) ?? { reviewCount: 0, standardizationCandidates: 0 };
      group.reviewCount++;
      if (r.candidateForStandardization) group.standardizationCandidates++;
      groups.set(r.userId, group);
    }
    return {
      totalReviews: reviews.length,
      uniqueReportsReviewed: new Set(reviews.map((r) => r.reportId)).size,
      standardizationCandidates: reviews.filter((r) => r.candidateForStandardization).length,
      adjustedReviews: reviews.filter((r) => r.isAdjusted).length,
      bySteward: await Promise.all(
        [...groups].map(async ([userId, stats]) => {
          const user = await ctx.db.get(userId);
          return { userId, name: user?.officialName || user?.name || "Deleted user", ...stats };
        }),
      ),
    };
  },
});

export const getSeriesStandingsPenalties = internalQuery({
  args: { ...actor, seriesId: v.string() },
  handler: async (ctx, a) => {
    requireAccess(a, "read:statistics", "steward");
    const id = normalize(ctx, "series", a.seriesId);
    const get = cacheQueryDocuments(ctx.db);
    const points = await getSeriesLicensePointTotals(ctx, id);
    const drivers = await ctx.db
      .query("drivers")
      .withIndex("by_championship", (q) => q.eq("championshipId", id))
      .collect();
    const standings = await Promise.all(
      drivers.map(async (d) => {
        const assigned = await ctx.db
          .query("driverSeriesPenalties")
          .withIndex("by_driver_and_series", (q) => q.eq("driverId", d._id).eq("seriesId", id))
          .collect();
        return {
          driverId: d._id,
          displayName: await display(get, d),
          totalLicensePoints: points.get(d._id) ?? 0,
          driverSeriesPenalties: await Promise.all(
            assigned.map(async (p) => ({ ...p, ...(await penaltyInfo(get, p)) })),
          ),
          unservedPenaltyCount: assigned.filter((p) => !p.isServed).length,
        };
      }),
    );
    return standings.sort((x, y) => y.totalLicensePoints - x.totalLicensePoints);
  },
});

export const listRaceBanReviews = internalQuery({
  args: {
    ...actor,
    seriesId: str,
    status: v.optional(v.union(v.literal("open"), v.literal("scheduled"), v.literal("completed"))),
    driverId: str,
    limit,
  },
  handler: async (ctx, a) => {
    requireAccess(a, "read:race_ban_reviews");
    const series = optionalId(ctx, "series", a.seriesId);
    const driver = optionalId(ctx, "drivers", a.driverId);
    const manager = isRoleAtLeast(a.effectiveRole, "head_steward");
    const own = new Set(manager ? [] : (await linked(ctx, a)).map((d) => d._id));
    const reviews = driver
      ? await ctx.db
          .query("raceBanReviews")
          .withIndex("by_driver", (q) => q.eq("driverId", driver))
          .collect()
      : series
        ? await ctx.db
            .query("raceBanReviews")
            .withIndex("by_series", (q) => q.eq("seriesId", series))
            .collect()
        : await ctx.db.query("raceBanReviews").collect();
    const get = cacheQueryDocuments(ctx.db);
    return Promise.all(
      reviews
        .filter(
          (r) =>
            (manager || r.userId === a.userId || own.has(r.driverId)) &&
            (!series || series === r.seriesId) &&
            (!a.status || a.status === r.status),
        )
        .sort((x, y) => y.createdAt - x.createdAt)
        .slice(0, take(a.limit))
        .map(async (r) => ({
          _id: r._id,
          driverId: r.driverId,
          seriesId: r.seriesId,
          status: r.status,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          availabilityWindows: r.availabilityWindows,
          selectedMeetingStartAt: r.selectedMeetingStartAt,
          selectedMeetingEndAt: r.selectedMeetingEndAt,
          ...(manager && { notes: r.notes }),
          driverName: (await driverSummary(get, r.driverId))?.displayName,
          seriesName: (await get(r.seriesId))?.name,
          ...(await penaltyInfo(get, r)),
        })),
    );
  },
});

export const listStewards = internalQuery({
  args: {
    ...actor,
    role: v.optional(
      v.union(
        v.literal("steward"),
        v.literal("head_steward"),
        v.literal("event_manager"),
        v.literal("league_manager"),
      ),
    ),
  },
  handler: async (ctx, a) => {
    requireAccess(a, "read:users", "steward");
    const roles = new Map(
      (await ctx.db.query("roles").collect())
        .filter((r) => AGENT_ROLES.slice(1).some((name) => name === r.name) && (!a.role || a.role === r.name))
        .map((r) => [r._id, r]),
    );
    return (await ctx.db.query("users").collect()).flatMap(
      ({ _id, name, officialName, discordUsername, roleId }) => {
        const role = roles.get(roleId);
        return role
          ? [
              {
                _id,
                name,
                officialName,
                discordUsername,
                role: { name: role.name, displayName: role.displayName },
              },
            ]
          : [];
      },
    );
  },
});

export const getOverviewResource = internalQuery({
  args: actor,
  handler: async (ctx, a) => {
    const allowed = await visibility(ctx, a);
    return {
      effectiveRole: a.effectiveRole,
      mode: "read_only",
      ...(a.scopes.includes("read:series") && {
        activeSeries: (await visibleSeries(ctx, a, true)).map(({ _id, name }) => ({ _id, name })),
      }),
      ...(a.scopes.includes("read:reports") && {
        reportStatusCounts: counts((await ctx.db.query("reports").collect()).filter(allowed.report)),
      }),
    };
  },
});

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { recordChanges } from "./lib/audit";
import { requireExactRole } from "./lib/auth";
import { MIN_MATCH_CONFIDENCE } from "./lib/deterministicMatcher";
import { getDiscordMessageId, isDiscordAuthorId } from "./lib/discordMessage";
import { requireCorrectionActor } from "./lib/discordAuth";
import { UserFacingError } from "./lib/errors";
import { matchTrack, type EventWithRaces } from "./lib/raceMatcher";
import { checkUserDriverConflict } from "./lib/reports";
import { analyzeMessages, type EventMatchContext, type EventReport, type FetchedChannelBatch, type LinkingResult, type SelfReportLinkCandidate } from "./lib/selfReportAnalysis";
import { clearSelfReportEvidence, hasLinkedSelfReport, selfReportLinkChanges } from "./lib/selfReportEvidence";
import { getSelfReportDateRange } from "./lib/selfReportWindow";
import { assertCorrectionActorAndTarget, findTestModeOwnership } from "./lib/testMode";
import { discordMessageValidator, type DiscordMessage } from "./selfReportDiscord";

const STAFF_ROLES = ["steward", "head_steward", "event_manager", "league_manager"] as const;
const AUTO_LINK_CONFIDENCE = 0.8;
type VerifiedActor = { currentUserId: Id<"users">; testSessionToken?: string };

export const getEventReportsWithDrivers = internalQuery({
  args: { currentUserId: v.id("users"), testSessionToken: v.optional(v.string()), eventId: v.id("events") },
  handler: async (ctx, args): Promise<EventMatchContext> => {
    await requireExactRole(ctx, args.currentUserId, STAFF_ROLES);
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new UserFacingError("Event not found");
    if (args.testSessionToken && !await findTestModeOwnership(ctx, "series", event.seriesId) &&
        !await findTestModeOwnership(ctx, "events", event._id)) {
      throw new UserFacingError("Test mode sessions can only analyze fixture events");
    }

    const [seriesEvents, drivers, reports, allSeries] = await Promise.all([
      ctx.db.query("events").withIndex("by_series", (q) => q.eq("seriesId", event.seriesId)).collect(),
      ctx.db.query("drivers").withIndex("by_championship", (q) => q.eq("championshipId", event.seriesId)).collect(),
      ctx.db.query("reports").withIndex("by_event", (q) => q.eq("eventId", event._id)).collect(),
      ctx.db.query("series").collect(),
    ]);
    const currentSeries = allSeries.find((entry) => entry._id === event.seriesId);
    const otherSeriesNames = allSeries
      .filter((entry) => entry._id !== event.seriesId && entry.isActive !== false && entry.name !== currentSeries?.name)
      .map((entry) => entry.name);
    const driverIds = new Set(drivers.map((driver) => driver._id));
    // Older reports may refer to driver documents created before series-scoped entries.
    const additionalDriverIds = new Set(reports.flatMap((report) =>
      [report.reportingDriverId, report.reportedDriverId].filter((id): id is Id<"drivers"> => !!id && !driverIds.has(id))));
    const additionalDrivers = (await Promise.all([...additionalDriverIds].map((id) => ctx.db.get(id))))
      .filter((driver): driver is Doc<"drivers"> => driver !== null &&
        (driver.championshipId === undefined || driver.championshipId === event.seriesId));
    const knownDrivers = [...drivers, ...additionalDrivers];
    const userIds = new Set<Id<"users">>();
    for (const driver of knownDrivers) if (driver.userId) userIds.add(driver.userId);
    for (const report of reports) if (report.reportingUserId) userIds.add(report.reportingUserId);
    const [userDocuments, events] = await Promise.all([
      Promise.all([...userIds].map((id) => ctx.db.get(id))),
      Promise.all(seriesEvents.map(async (entry): Promise<EventWithRaces> => ({
        _id: entry._id,
        seriesId: entry.seriesId,
        eventNumber: entry.eventNumber,
        eventDate: entry.eventDate,
        trackName: entry.trackName,
        races: entry._id === event._id || (matchTrack(entry.trackName, event.trackName)?.confidence ?? 0) >= 0.85
          ? await ctx.db.query("races").withIndex("by_event", (q) => q.eq("eventId", entry._id)).collect()
          : [],
      }))),
    ]);

    const users = userDocuments.filter((user): user is Doc<"users"> => user !== null);
    const usersById = new Map(users.map((user) => [user._id, user]));
    const driversById = new Map(knownDrivers.map((driver) => [driver._id, driver]));
    const seriesDriversByUser = new Map<Id<"users">, Doc<"drivers"> | null>();
    for (const driver of drivers) {
      if (driver.userId) seriesDriversByUser.set(driver.userId, seriesDriversByUser.has(driver.userId) ? null : driver);
    }
    const target = events.find((entry) => entry._id === event._id);
    if (!target) throw new UserFacingError("Event not found in its series");
    const raceNumbers = new Map(target.races.map((race) => [race._id, race.raceNumber]));

    const eventReports: EventReport[] = reports.flatMap((report) => {
      const raceNumber = raceNumbers.get(report.raceId);
      if (raceNumber === undefined) return [];
      const explicitDriver = report.reportingDriverId ? driversById.get(report.reportingDriverId) : undefined;
      const reportingDriver = (report.reportingUserId ? seriesDriversByUser.get(report.reportingUserId) : undefined) ?? explicitDriver;
      const reportedDriver = driversById.get(report.reportedDriverId);
      const reportingUserId = report.reportingUserId ?? reportingDriver?.userId;
      const reportingUser = reportingUserId ? usersById.get(reportingUserId) : undefined;
      const reportedUser = reportedDriver?.userId ? usersById.get(reportedDriver.userId) : undefined;

      const messageId = report.selfReportMessageId ??
        (report.selfReportMessageUrl ? getDiscordMessageId(report.selfReportMessageUrl) : undefined);
      return [{
        reportId: report._id,
        ticketNumber: report.reportId ?? null,
        isFinalized: report.isFinalized || report.status === "finalized",
        isStewardReported: report.isStewardReported === true,
        alreadyLinked: hasLinkedSelfReport(report),
        ...(messageId ? { selfReportMessageId: messageId } : {}),
        ...(report.selfReportCandidateId ? { selfReportCandidateId: report.selfReportCandidateId } : {}),
        ...(report.selfReportMatchConfidence !== undefined ? { selfReportMatchConfidence: report.selfReportMatchConfidence } : {}),
        ...(report.selfReportMatchReason ? { selfReportMatchReason: report.selfReportMatchReason } : {}),
        reportingDriverId: reportingDriver?._id ?? null,
        reportingDriverName: reportingDriver?.driverName ?? reportingUser?.officialName ?? reportingUser?.name ?? null,
        reportingDriverNumber: reportingDriver?.driverNumber ?? null,
        reportingDiscordId: reportingUser?.discordId ?? null,
        reportingUsername: reportingUser?.discordUsername ?? reportingDriver?.username ?? null,
        reportedDriverId: reportedDriver?._id ?? report.reportedDriverId,
        reportedDriverName: reportedDriver?.driverName ?? null,
        reportedDriverNumber: reportedDriver?.driverNumber ?? null,
        reportedDiscordId: reportedUser?.discordId ?? null,
        reportedUsername: reportedUser?.discordUsername ?? reportedDriver?.username ?? null,
        expectedReportedDriverId: report.reportedDriverId,
        expectedEventId: report.eventId,
        expectedRaceId: report.raceId,
        eventId: event._id,
        raceId: report.raceId,
        seriesId: event.seriesId,
        trackName: event.trackName,
        raceNumber,
        lap: report.lap,
        turn: report.turn,
        description: report.description,
        status: report.status,
      }];
    });

    return {
      event: target,
      ...(currentSeries?.name ? { seriesName: currentSeries.name } : {}),
      otherSeriesNames,
      ...getSelfReportDateRange(event.eventDate, seriesEvents), events, drivers: knownDrivers, users,
      reports: eventReports, allowTestMode: !!args.testSessionToken,
    };
  },
});

const linkArgs = {
  reportId: v.id("reports"),
  expectedReportedDriverId: v.id("drivers"),
  expectedEventId: v.id("events"),
  expectedRaceId: v.id("races"),
  messageId: v.string(),
  messageUrl: v.string(),
  candidateId: v.string(),
  confidence: v.optional(v.number()),
  reason: v.optional(v.string()),
  snippet: v.optional(v.string()),
};
const unlinkArgs = { reportId: v.id("reports") };
const actorArgs = { currentUserId: v.id("users"), testSessionToken: v.optional(v.string()) };
async function verifyActor(ctx: ActionCtx, accessToken: string): Promise<VerifiedActor> {
  const { userId, testSessionToken } = await requireCorrectionActor(ctx, accessToken);
  return { currentUserId: userId, ...(testSessionToken ? { testSessionToken } : {}) };
}

export const getLinkedEvidenceForReport = action({
  args: { discordAccessToken: v.string(), reportId: v.id("reports") },
  handler: async (ctx, { discordAccessToken, reportId }): Promise<LinkedSelfReportEvidence | null> =>
    ctx.runQuery(internal.selfReportLinking.getLinkedEvidenceVerified, {
      ...await verifyActor(ctx, discordAccessToken), reportId,
    }),
});

export type LinkedSelfReportEvidence = Pick<Doc<"reports">,
  "_id" | "isFinalized" | "selfReportMessageId" | "selfReportMessageUrl" | "selfReportParsedAt" |
  "selfReportMatchConfidence" | "selfReportMatchReason" | "selfReportSnippet">;

export const getLinkedEvidenceVerified = internalQuery({
  args: { ...actorArgs, reportId: v.id("reports") },
  handler: async (ctx, args): Promise<LinkedSelfReportEvidence | null> => {
    await requireExactRole(ctx, args.currentUserId, STAFF_ROLES);
    const report = await ctx.db.get(args.reportId);
    if (!report) return null;
    await assertCorrectionActorAndTarget(ctx, args.currentUserId, args.testSessionToken, report);
    if (!hasLinkedSelfReport(report)) return null;
    const { _id, selfReportMessageId, selfReportMessageUrl, selfReportParsedAt,
      selfReportMatchConfidence, selfReportMatchReason, selfReportSnippet } = report;
    const isFinalized = report.isFinalized || report.status === "finalized";
    return { _id, isFinalized, selfReportMessageId, selfReportMessageUrl, selfReportParsedAt,
      selfReportMatchConfidence, selfReportMatchReason, selfReportSnippet };
  },
});

export const linkSelfReportToReport = action({
  args: { discordAccessToken: v.string(), ...linkArgs },
  handler: async (ctx, { discordAccessToken, ...link }): Promise<{ reportId: Id<"reports"> }> =>
    ctx.runMutation(internal.selfReportLinking.linkSelfReportVerified, {
      ...await verifyActor(ctx, discordAccessToken), ...link,
    }),
});

export const unlinkSelfReport = action({
  args: { discordAccessToken: v.string(), ...unlinkArgs },
  handler: async (ctx, { discordAccessToken, ...link }): Promise<{ reportId: Id<"reports"> }> =>
    ctx.runMutation(internal.selfReportLinking.unlinkSelfReportVerified, {
      ...await verifyActor(ctx, discordAccessToken), ...link,
    }),
});

export const linkSelfReportVerified = internalMutation({
  args: { ...actorArgs, ...linkArgs },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.currentUserId, STAFF_ROLES);
    const report = await ctx.db.get(args.reportId);
    if (!report) throw new UserFacingError("Report not found");
    await assertCorrectionActorAndTarget(ctx, args.currentUserId, args.testSessionToken, report);
    if (report.isFinalized || report.status === "finalized" || report.status === "rejected") {
      throw new UserFacingError("Only open reports can be linked");
    }
    const conflict = await checkUserDriverConflict(ctx, args.currentUserId, report);
    if (conflict.hasConflict && !(report.isStewardReported && conflict.conflictType === "reporting_user")) {
      throw new UserFacingError("You cannot link a self-report to a ticket you are involved in");
    }
    if (report.reportedDriverId !== args.expectedReportedDriverId ||
        report.eventId !== args.expectedEventId || report.raceId !== args.expectedRaceId) {
      throw new UserFacingError("The ticket incident changed. Scan again before linking.");
    }
    if (hasLinkedSelfReport(report)) {
      throw new UserFacingError("Report is already linked to a self-report message");
    }
    const messageId = args.messageId.trim();
    const messageUrl = args.messageUrl.trim();
    const candidateId = args.candidateId.trim();
    if (!messageId || messageId.length > 120 || !candidateId.startsWith(`${messageId}:`) ||
        !/^[0-9a-f]{64}$/.test(candidateId.slice(messageId.length + 1))) {
      throw new UserFacingError("Invalid self-report message or incident ID");
    }
    if (messageUrl && getDiscordMessageId(messageUrl) !== messageId) {
      throw new UserFacingError("The Discord link must point to the selected message");
    }
    if (args.confidence !== undefined &&
        (!Number.isFinite(args.confidence) || args.confidence < 0 || args.confidence > 1)) {
      throw new UserFacingError("Invalid match confidence");
    }
    if (await ctx.db.query("reports")
      .withIndex("by_event_and_self_report_candidate", (q) =>
        q.eq("eventId", report.eventId).eq("selfReportCandidateId", candidateId))
      .first()) {
      throw new UserFacingError("This incident and driver are already linked to a report");
    }

    const now = Date.now();
    const updates = {
      isSelfReport: true,
      selfReportMessageId: messageId,
      selfReportPriorIsSelfReport: report.isSelfReport ?? false,
      selfReportMessageUrl: messageUrl || undefined,
      selfReportParsedAt: now,
      selfReportMatchConfidence: args.confidence,
      selfReportMatchReason: args.reason?.trim().slice(0, 500) || undefined,
      selfReportSnippet: args.snippet?.trim().slice(0, 350) || undefined,
      selfReportCandidateId: candidateId,
      updatedAt: now,
    };
    const changes = selfReportLinkChanges(report, true, updates.isSelfReport);
    await ctx.db.patch(report._id, updates);
    await recordChanges(ctx, {
      tableName: "reports", documentId: report._id, changedByUserId: args.currentUserId, changes,
    });
    return { reportId: report._id };
  },
});

export const unlinkSelfReportVerified = internalMutation({
  args: { ...actorArgs, ...unlinkArgs },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.currentUserId, STAFF_ROLES);
    const report = await ctx.db.get(args.reportId);
    if (!report) throw new UserFacingError("Report not found");
    await assertCorrectionActorAndTarget(ctx, args.currentUserId, args.testSessionToken, report);
    if (report.isFinalized || report.status === "finalized") throw new UserFacingError("Finalized reports cannot be unlinked");
    const conflict = await checkUserDriverConflict(ctx, args.currentUserId, report);
    if (conflict.hasConflict && !(report.isStewardReported && conflict.conflictType === "reporting_user")) {
      throw new UserFacingError("You cannot unlink a self-report from a ticket you are involved in");
    }
    if (!hasLinkedSelfReport(report)) return { reportId: report._id };

    const updates = { ...clearSelfReportEvidence(report), updatedAt: Date.now() };
    const changes = selfReportLinkChanges(report, false, updates.isSelfReport);
    await ctx.db.patch(report._id, updates);
    await recordChanges(ctx, {
      tableName: "reports", documentId: report._id, changedByUserId: args.currentUserId, changes,
    });
    return { reportId: report._id };
  },
});

const analysisArgs = {
  eventId: v.id("events"),
  discordAccessToken: v.string(),
  autoLink: v.optional(v.boolean()),
  minConfidence: v.optional(v.number()),
  debug: v.optional(v.boolean()),
  useAI: v.optional(v.boolean()),
};

interface AnalysisArgs {
  eventId: Id<"events">;
  discordAccessToken: string;
  autoLink?: boolean;
  minConfidence?: number;
  debug?: boolean;
  useAI?: boolean;
  includeMessages?: boolean;
}

async function processMessages(
  ctx: ActionCtx,
  args: AnalysisArgs,
  suppliedBatch?: Pick<FetchedChannelBatch, "messages" | "truncated">,
): Promise<LinkingResult> {
  const actor = await verifyActor(ctx, args.discordAccessToken);
  const context = await ctx.runQuery(internal.selfReportLinking.getEventReportsWithDrivers, { ...actor, eventId: args.eventId });
  if (suppliedBatch?.messages.some(({ authorId }) => authorId && !isDiscordAuthorId(authorId, !!actor.testSessionToken))) {
    throw new UserFacingError("Enter a valid Discord author ID");
  }
  const { startDate, endDate } = context;
  const { messages, truncated } = suppliedBatch ??
    await ctx.runAction(internal.selfReportDiscord.fetchMessagesInDateRange, { startDate, endDate });

  const result = await analyzeMessages(messages, context, args.useAI ?? true, args.debug);
  result.truncated = truncated;
  if (args.includeMessages && !suppliedBatch) {
    result.fetchedChannelBatch = { messages, truncated, startDate, endDate };
  }
  if (!args.autoLink || truncated) return result;

  const threshold = Math.max(MIN_MATCH_CONFIDENCE, args.minConfidence ?? AUTO_LINK_CONFIDENCE);
  if (!Number.isFinite(threshold) || threshold > 1) throw new UserFacingError("Invalid auto-link confidence");
  for (const candidate of result.candidates) {
    if (candidate.linked || !candidate.ticket || candidate.ticket.isFinalized || !candidate.match?.autoLinkEligible || candidate.match.confidence < threshold) continue;
    try {
      const { reportId } = await ctx.runMutation(internal.selfReportLinking.linkSelfReportVerified, {
        ...actor, reportId: candidate.ticket.reportId, messageId: candidate.messageId, messageUrl: candidate.messageUrl,
        expectedReportedDriverId: candidate.ticket.expectedReportedDriverId,
        expectedEventId: candidate.ticket.expectedEventId,
        expectedRaceId: candidate.ticket.expectedRaceId,
        candidateId: candidate.candidateId, confidence: candidate.match.confidence, reason: candidate.match.matchReason,
        snippet: candidate.displayDescription ?? candidate.parsed.description,
      });
      candidate.linked = true;
      result.linked.push({ messageId: candidate.messageId, reportId });
    } catch (error) {
      result.skipped.push({ messageId: candidate.messageId, reason: error instanceof Error ? error.message : "Link failed" });
    }
  }
  return result;
}

export const processSelfReportsForEvent = action({
  args: { ...analysisArgs, includeMessages: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<LinkingResult> => processMessages(ctx, args),
});

export const analyzeSelfReportMessages = action({
  args: { ...analysisArgs, messages: v.array(discordMessageValidator), truncated: v.optional(v.boolean()) },
  handler: async (ctx, { messages, truncated = false, ...args }): Promise<LinkingResult> =>
    processMessages(ctx, args, { messages, truncated }),
});

export const analyzeManualSelfReports = analyzeSelfReportMessages;

export const getLinkableCandidatesForEvent = action({
  args: analysisArgs,
  handler: async (ctx, args): Promise<SelfReportLinkCandidate[]> =>
    (await processMessages(ctx, { ...args, autoLink: false })).candidates,
});

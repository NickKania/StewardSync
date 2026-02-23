import { query, mutation, action } from "./_generated/server";
import { v } from "convex/values";
import { Id, Doc } from "./_generated/dataModel";
import { parseSelfReportMessage, isSelfReportFormat, ParsedSelfReport } from "./lib/selfReportParser";
import { matchRace, EventWithRaces, RaceMatchResult } from "./lib/raceMatcher";
import { matchSelfReportsWithAI, AISelfReportInput, AIReportInput, AIMatchResult } from "./lib/aiMatcher";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const GET_EVENT_DATE_RANGE_FN = "selfReportLinking:getEventDateRange" as any;
const GET_SERIES_EVENTS_FN = "selfReportLinking:getSeriesEventsWithRaces" as any;
const GET_DRIVER_BY_DISCORD_FN = "selfReportLinking:getDriverByDiscordId" as any;
const GET_EVENT_REPORTS_FN = "selfReportLinking:getEventReportsWithDrivers" as any;
const LINK_SELF_REPORT_FN = "selfReportLinking:linkSelfReportToReport" as any;
const FETCH_MESSAGES_FN = "selfReportDiscord:fetchMessagesInDateRange" as any;

export interface SelfReportLinkCandidate {
  messageId: string;
  messageUrl: string;
  messageContent: string;
  authorId: string;
  authorUsername: string;
  timestamp: number;
  parsed: ParsedSelfReport;
  raceMatch: RaceMatchResult | null;
  reportingDriver: Doc<"drivers"> | null;
  reportedDriver: Doc<"drivers"> | null;
  aiMatch: {
    matchedReportId: string | null;
    confidence: number;
    matchReason: string;
  } | null;
  warnings: string[];
}

export interface LinkingResult {
  totalMessages: number;
  selfReportMessages: number;
  candidates: SelfReportLinkCandidate[];
  linked: Array<{
    messageId: string;
    reportId: Id<"reports">;
  }>;
  skipped: Array<{
    messageId: string;
    reason: string;
  }>;
}

export const getEventDateRange = query({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (!event) {
      throw new Error("Event not found");
    }

    const seriesEvents = await ctx.db
      .query("events")
      .withIndex("by_series", (q) => q.eq("seriesId", event.seriesId))
      .collect();

    seriesEvents.sort((a, b) => a.eventDate - b.eventDate);

    const currentIndex = seriesEvents.findIndex((e) => e._id === args.eventId);
    const nextEvent = currentIndex >= 0 && currentIndex < seriesEvents.length - 1
      ? seriesEvents[currentIndex + 1]
      : null;

    const startDate = event.eventDate;
    const endDate = nextEvent ? nextEvent.eventDate : event.eventDate + SEVEN_DAYS_MS;

    return {
      event,
      startDate,
      endDate,
      nextEvent: nextEvent ?? null,
    };
  },
});

export const getSeriesEventsWithRaces = query({
  args: { seriesId: v.id("series") },
  handler: async (ctx, args) => {
    const events = await ctx.db
      .query("events")
      .withIndex("by_series", (q) => q.eq("seriesId", args.seriesId))
      .collect();

    const eventsWithRaces: EventWithRaces[] = await Promise.all(
      events.map(async (event) => {
        const races = await ctx.db
          .query("races")
          .withIndex("by_event", (q) => q.eq("eventId", event._id))
          .collect();

        return {
          _id: event._id,
          trackName: event.trackName,
          eventDate: event.eventDate,
          seriesId: event.seriesId,
          races: races.map((r) => ({
            _id: r._id,
            raceNumber: r.raceNumber,
            sessionName: r.sessionName,
          })),
        };
      })
    );

    return eventsWithRaces;
  },
});

export const getEventReportsWithDrivers = query({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    const reports = await ctx.db
      .query("reports")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .collect();

    const reportsWithDrivers = await Promise.all(
      reports.map(async (report) => {
        const event = await ctx.db.get(report.eventId);
        const race = await ctx.db.get(report.raceId);
        const reportingDriver = report.reportingDriverId
          ? await ctx.db.get(report.reportingDriverId)
          : null;
        const reportedDriver = report.reportedDriverId
          ? await ctx.db.get(report.reportedDriverId)
          : null;

        return {
          reportId: report._id,
          reportingDriverName: reportingDriver?.driverName ?? null,
          reportingDriverNumber: reportingDriver?.driverNumber ?? null,
          reportedDriverName: reportedDriver?.driverName ?? null,
          reportedDriverNumber: reportedDriver?.driverNumber ?? null,
          trackName: event?.trackName ?? "Unknown",
          raceNumber: race?.raceNumber ?? 1,
          lap: report.lap,
          turn: report.turn,
          description: report.description,
          status: report.status,
        };
      })
    );

    return reportsWithDrivers;
  },
});

export const getDriverByDiscordId = query({
  args: { discordId: v.string() },
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_discord_id", (q) => q.eq("discordId", args.discordId))
      .first();

    if (!user) return null;

    const driver = await ctx.db
      .query("drivers")
      .withIndex("by_user_id", (q) => q.eq("userId", user._id))
      .first();

    return driver ?? null;
  },
});

export const linkSelfReportToReport = mutation({
  args: {
    reportId: v.id("reports"),
    messageId: v.string(),
    messageUrl: v.string(),
    parsedData: v.object({
      reportingDiscordId: v.string(),
      reportedDiscordId: v.string(),
      raceInfo: v.object({
        track: v.string(),
        raceNumber: v.number(),
      }),
      lap: v.string(),
      turn: v.string(),
      description: v.string(),
    }),
    currentUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const report = await ctx.db.get(args.reportId);
    if (!report) {
      throw new Error("Report not found");
    }

    if (report.selfReportMessageId) {
      throw new Error("Report is already linked to a self-report message");
    }

    await ctx.db.patch(args.reportId, {
      isSelfReport: true,
      selfReportMessageId: args.messageId,
      selfReportMessageUrl: args.messageUrl,
      selfReportParsedAt: Date.now(),
      updatedAt: Date.now(),
    });

    return { success: true, reportId: args.reportId };
  },
});

export const unlinkSelfReport = mutation({
  args: {
    reportId: v.id("reports"),
    currentUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const report = await ctx.db.get(args.reportId);
    if (!report) {
      throw new Error("Report not found");
    }

    await ctx.db.patch(args.reportId, {
      isSelfReport: false,
      selfReportMessageId: undefined,
      selfReportMessageUrl: undefined,
      selfReportParsedAt: undefined,
      updatedAt: Date.now(),
    });

    return { success: true, reportId: args.reportId };
  },
});

export const processSelfReportsForEvent = action({
  args: {
    eventId: v.id("events"),
    autoLink: v.optional(v.boolean()),
    minConfidence: v.optional(v.number()),
    debug: v.optional(v.boolean()),
    useAI: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<LinkingResult> => {
    const autoLink = args.autoLink ?? false;
    const minConfidence = args.minConfidence ?? 0.7;
    const debug = args.debug ?? false;
    const useAI = args.useAI ?? true;

    const dateRange: any = await ctx.runQuery(GET_EVENT_DATE_RANGE_FN, {
      eventId: args.eventId,
    });

    const seriesEvents: any = await ctx.runQuery(GET_SERIES_EVENTS_FN, {
      seriesId: dateRange.event.seriesId,
    });

    const existingReports: AIReportInput[] = await ctx.runQuery(GET_EVENT_REPORTS_FN, {
      eventId: args.eventId,
    });

    const messages: any = await ctx.runAction(FETCH_MESSAGES_FN, {
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
    });

    if (debug) {
      console.log(`\nSelf-Report Linking: ${dateRange.event.trackName} (${new Date(dateRange.event.eventDate).toISOString().split('T')[0]})`);
      console.log(`${messages.length} messages → ${existingReports.length} reports`);
    }

    const candidates: SelfReportLinkCandidate[] = [];
    const aiMatchInputs: AISelfReportInput[] = [];
    const linked: LinkingResult["linked"] = [];
    const skipped: LinkingResult["skipped"] = [];

    const parseErrors: Array<{ messageId: string; author: string; error: string }> = [];
    
    for (const message of messages) {
      const isSelfReport = isSelfReportFormat(message.content);
      
      if (!isSelfReport) {
        continue;
      }

      const parseResult = parseSelfReportMessage(message.content);
      if (!parseResult.success || !parseResult.data) {
        parseErrors.push({
          messageId: message.id,
          author: message.authorUsername,
          error: parseResult.error ?? 'Unknown parse error',
        });
        skipped.push({
          messageId: message.id,
          reason: `Parse error: ${parseResult.error}`,
        });
        continue;
      }

      const parsed = parseResult.data;
      const warnings: string[] = [];

      const raceMatch = matchRace(
        parsed.raceInfo.track,
        parsed.raceInfo.raceNumber,
        seriesEvents
      );

      if (!raceMatch) {
        warnings.push(`Could not match race: "${parsed.raceInfo.track} race ${parsed.raceInfo.raceNumber}"`);
      }

      const reportingDriver: any = await ctx.runQuery(GET_DRIVER_BY_DISCORD_FN, {
        discordId: parsed.reportingDiscordId,
      });

      if (!reportingDriver) {
        warnings.push(`Reporting driver not found for Discord ID: ${parsed.reportingDiscordId}`);
      }

      const reportedDriver: any = await ctx.runQuery(GET_DRIVER_BY_DISCORD_FN, {
        discordId: parsed.reportedDiscordId,
      });

      if (!reportedDriver) {
        warnings.push(`Reported driver not found for Discord ID: ${parsed.reportedDiscordId}`);
      }

      const candidate: SelfReportLinkCandidate = {
        messageId: message.id,
        messageUrl: message.url,
        messageContent: message.content,
        authorId: message.authorId,
        authorUsername: message.authorUsername,
        timestamp: message.timestamp,
        parsed,
        raceMatch,
        reportingDriver: reportingDriver ?? null,
        reportedDriver: reportedDriver ?? null,
        aiMatch: null,
        warnings,
      };

      candidates.push(candidate);

      if (useAI) {
        aiMatchInputs.push({
          messageId: message.id,
          messageUrl: message.url,
          reportingDriverName: reportingDriver?.driverName ?? parsed.reportingDriverName ?? null,
          reportingDriverNumber: reportingDriver?.driverNumber ?? null,
          reportedDriverName: reportedDriver?.driverName ?? parsed.reportedDriverName ?? null,
          reportedDriverNumber: reportedDriver?.driverNumber ?? null,
          trackName: parsed.raceInfo.track,
          raceNumber: parsed.raceInfo.raceNumber,
          lap: parsed.lap,
          turn: parsed.turn,
          description: parsed.description,
        });
      }
    }

    let aiMatches: AIMatchResult[] = [];
    if (useAI && aiMatchInputs.length > 0 && existingReports.length > 0) {
    if (debug) {
      console.log(`\nMatching ${aiMatchInputs.length} candidates...`);
    }
      
      aiMatches = await matchSelfReportsWithAI(aiMatchInputs, existingReports, false);

      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i];
        const aiMatch = aiMatches.find((m) => m.messageId === candidate.messageId);
        
        if (aiMatch) {
          candidate.aiMatch = {
            matchedReportId: aiMatch.matchedReportId,
            confidence: aiMatch.confidence,
            matchReason: aiMatch.matchReason,
          };
        }
      }
    }

    const autoLinkErrors: Array<{ messageId: string; error: string }> = [];
    
    if (autoLink) {
      for (const candidate of candidates) {
        if (candidate.aiMatch?.matchedReportId && candidate.aiMatch.confidence >= minConfidence) {
          try {
            await ctx.runMutation(LINK_SELF_REPORT_FN, {
              reportId: candidate.aiMatch.matchedReportId as Id<"reports">,
              messageId: candidate.messageId,
              messageUrl: candidate.messageUrl,
              parsedData: {
                reportingDiscordId: candidate.parsed.reportingDiscordId,
                reportedDiscordId: candidate.parsed.reportedDiscordId,
                raceInfo: candidate.parsed.raceInfo,
                lap: candidate.parsed.lap,
                turn: candidate.parsed.turn,
                description: candidate.parsed.description,
              },
            });
            linked.push({
              messageId: candidate.messageId,
              reportId: candidate.aiMatch.matchedReportId as Id<"reports">,
            });
          } catch (error) {
            autoLinkErrors.push({
              messageId: candidate.messageId,
              error: error instanceof Error ? error.message : "Unknown error",
            });
            skipped.push({
              messageId: candidate.messageId,
              reason: `Failed to link: ${error instanceof Error ? error.message : "Unknown error"}`,
            });
          }
        }
      }
    }

    if (debug) {
      console.log(`\nFound ${candidates.length} self-reports`);
      
      const matched = candidates.filter((c) => c.aiMatch?.matchedReportId);
      if (matched.length > 0) {
        console.log(`\nMatched (${matched.length}):`);
        for (const c of matched) {
          const conf = c.aiMatch ? Math.round(c.aiMatch.confidence * 100) : 0;
          const name = c.reportingDriver?.driverName ?? c.parsed.reportingDriverName ?? "Unknown";
          console.log(`  ${name} → Report #${c.aiMatch?.matchedReportId?.slice(-6)} (${conf}%)`);
        }
      }
      
      if (linked.length > 0) {
        console.log(`\nLinked: ${linked.length}`);
      }
      
      const noMatch = candidates.filter((c) => !c.aiMatch?.matchedReportId);
      if (noMatch.length > 0) {
        console.log(`\nNo match (${noMatch.length}):`);
        for (const c of noMatch) {
          const name = c.reportingDriver?.driverName ?? c.parsed.reportingDriverName ?? "Unknown";
          console.log(`  ${name}: ${c.aiMatch?.matchReason ?? "unknown"}`);
        }
      }
      
      if (parseErrors.length > 0) {
        console.log(`\nParse errors (${parseErrors.length}):`);
        for (const e of parseErrors) {
          console.log(`  ${e.author}: ${e.error}`);
        }
      }
    }

    return {
      totalMessages: messages.length,
      selfReportMessages: candidates.length,
      candidates,
      linked,
      skipped,
    };
  },
});

export const getLinkableCandidatesForEvent = action({
  args: {
    eventId: v.id("events"),
    debug: v.optional(v.boolean()),
    useAI: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<SelfReportLinkCandidate[]> => {
    const result: any = await ctx.runAction("selfReportLinking:processSelfReportsForEvent" as any, {
      eventId: args.eventId,
      autoLink: false,
      debug: args.debug,
      useAI: args.useAI,
    });

    return result.candidates;
  },
});

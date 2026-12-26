import { expect, it, mock, spyOn } from "bun:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { getByEntity, getByEntityField, getReportHistory } from "./changeHistory";
import { analyzeMessages, type EventMatchContext } from "./lib/selfReportAnalysis";
import { getById, getPendingForReview, list } from "./reports";
import { create as createReview, getByUser, update as updateReview, updateWithSecondSteward } from "./reviews";
import { fetchMessagesInDateRange, type DiscordMessage } from "./selfReportDiscord";
import { SESSION_TOKEN, withSession } from "../tests/session";
import {
  analyzeSelfReportMessages, getEventReportsWithDrivers, getLinkedEvidenceForReport, getLinkedEvidenceVerified,
  linkSelfReportToReport, linkSelfReportVerified, processSelfReportsForEvent, unlinkSelfReport, unlinkSelfReportVerified,
} from "./selfReportLinking";

function fixture() {
  const docs: Record<string, Record<string, unknown>> = {
    staff: { roleId: "steward-role" },
    "steward-role": { name: "steward" },
    driver: { roleId: "driver-role" },
    "driver-role": { name: "driver" },
    report: {
      _id: "report", reportedDriverId: "driver", eventId: "event", raceId: "race",
      status: "pending", isFinalized: false, isSelfReport: true,
    },
  };
  const history: Record<string, unknown>[] = [];
  const query = (table: string) => {
    const rows = {
      collect: async () => {
        if (table === "reports") return [docs["report"]];
        if (table === "changeHistory") return history;
        if (table === "reviews") return [{ reportId: "report" }];
        return [];
      },
      first: async () => null,
      unique: async () => null,
    };
    const ordered = { ...rows, order: () => rows };
    return {
      ...ordered,
      withIndex: () => ({
        ...ordered,
        unique: async () => table === "userSessions"
          ? { _id: "session", userId: "staff", token: "unused", createdAt: Date.now(), expiresAt: Date.now() + 60_000 }
          : null,
      }),
    };
  };
  const ctx = {
    db: {
      get: async (id: string) => docs[id] ?? null,
      patch: async (id: string, fields: Record<string, unknown>) => { docs[id] = { ...docs[id], ...fields }; },
      insert: async (_table: string, fields: Record<string, unknown>) => history.push(fields),
      query,
    },
  };
  return { ctx, docs, history };
}

const staffArgs = { currentUserId: "staff" as Id<"users">, reportId: "report" as Id<"reports"> };
const linkArgs = {
  ...staffArgs, expectedReportedDriverId: "driver" as Id<"drivers">,
  expectedEventId: "event" as Id<"events">, expectedRaceId: "race" as Id<"races">,
  messageId: "123", messageUrl: "https://canary.discordapp.com/channels/0/0/123?test=1",
  candidateId: `123:${"a".repeat(64)}`, reason: "private match reason", snippet: "private Discord excerpt", confidence: 0.9,
};
const STAFF_SESSION_TOKEN = SESSION_TOKEN;
const DRIVER_SESSION_TOKEN = `ss_sess_${"2".repeat(64)}`;

it("requires a verified staff identity and hides evidence in public reports, reviews, and history", async () => {
  const { ctx, history } = fixture();
  await (linkSelfReportVerified as any)._handler(ctx, linkArgs);
  expect(history.map(({ fieldName }) => fieldName)).toEqual(["selfReportLinked"]);
  expect(history[0]).toMatchObject({ fromValue: "false", toValue: "true" });

  // Historical audit rows stay private as well.
  history.push({ fieldName: "selfReportSnippet", fromValue: "private legacy excerpt" });
  const historyArgs = { reportId: "report" as Id<"reports">, documentId: "report", tableName: "reports", sessionToken: STAFF_SESSION_TOKEN };
  const query = withSession(ctx, "staff", "steward") as unknown as QueryCtx;
  for (const result of [
    await getReportHistory._handler(query, historyArgs),
    await getByEntity._handler(query, historyArgs),
  ]) {
    expect(result.map(({ fieldName }) => fieldName)).toEqual(["selfReportLinked"]);
  }
  expect(await getByEntityField._handler(query, { ...historyArgs, fieldName: "selfReportSnippet" })).toEqual([]);
  for (const fn of [list, getById, getPendingForReview, getByUser]) {
    const result = await (fn as any)._handler(withSession(ctx, "staff", "steward"), { reportId: "report", userId: "driver", sessionToken: STAFF_SESSION_TOKEN });
    expect(JSON.stringify(result)).toContain('"isSelfReport":true');
    expect(JSON.stringify(result)).not.toContain('"selfReport');
  }

  const evidence = (getLinkedEvidenceVerified as any)._handler;
  await expect(evidence(ctx, { ...staffArgs, currentUserId: "driver" })).rejects.toThrow("Unauthorized");
  expect(await evidence(ctx, staffArgs)).toMatchObject({
    selfReportMessageId: linkArgs.messageId,
    selfReportMessageUrl: linkArgs.messageUrl,
    selfReportMatchReason: linkArgs.reason,
    selfReportMatchConfidence: linkArgs.confidence,
    selfReportSnippet: linkArgs.snippet,
    selfReportParsedAt: expect.any(Number),
  });

  // The public action derives its actor from a verified StewardSync session.
  const runQuery = async (_reference: unknown, args: Record<string, unknown>) => {
    if (args["sessionToken"] === DRIVER_SESSION_TOKEN) return "driver";
    if (args["sessionToken"] === STAFF_SESSION_TOKEN) return "staff";
    return evidence(ctx, args);
  };
  try {
    await expect((getLinkedEvidenceForReport as any)._handler({ runQuery }, {
      ...staffArgs, sessionToken: DRIVER_SESSION_TOKEN,
    })).rejects.toThrow("Unauthorized");
  } finally { /* no external Discord request is expected */ }
});

it("rejects driver scans, linking and unlinking through the public actions before accessing evidence", async () => {
  const { ctx, docs, history } = fixture();
  const { currentUserId: _staff, ...evidence } = linkArgs;
  const publicArgs = { reportId: staffArgs.reportId, eventId: linkArgs.expectedEventId, sessionToken: DRIVER_SESSION_TOKEN };
  const runAction = mock();
  const actionCtx = {
    runQuery: async (_ref: unknown, args: Parameters<typeof getEventReportsWithDrivers._handler>[1] & { discordId?: string }) =>
      args.sessionToken === DRIVER_SESSION_TOKEN ? "driver" :
        args.sessionToken === STAFF_SESSION_TOKEN ? "staff" :
        getEventReportsWithDrivers._handler(ctx as unknown as QueryCtx, args),
    runMutation: async (ref: FunctionReference<"mutation", "internal">, args: Parameters<typeof linkSelfReportVerified._handler>[1]) => {
      const mutation = getFunctionName(ref) === "selfReportLinking:unlinkSelfReportVerified" ? unlinkSelfReportVerified : linkSelfReportVerified;
      return mutation._handler(ctx as unknown as MutationCtx, args);
    },
    runAction,
  } as unknown as ActionCtx;
  await expect(processSelfReportsForEvent._handler(actionCtx, publicArgs)).rejects.toThrow("Unauthorized");
  await expect(analyzeSelfReportMessages._handler(actionCtx, { ...publicArgs, messages: [] })).rejects.toThrow("Unauthorized");
  await expect(linkSelfReportToReport._handler(actionCtx, { ...publicArgs, ...evidence })).rejects.toThrow("Unauthorized");
  await expect(unlinkSelfReport._handler(actionCtx, publicArgs)).rejects.toThrow("Unauthorized");
  expect(runAction).not.toHaveBeenCalled();
  expect(docs["report"].selfReportMessageId).toBeUndefined();
  expect(history).toEqual([]);
});

it("returns the fetched batch on request and preserves truncation when re-analyzing it", async () => {
  const eventId = "event" as Id<"events">;
  const startDate = Date.UTC(2026, 4, 9);
  const endDate = startDate + 86_400_000;
  const event = {
    _id: eventId, seriesId: "series", eventNumber: 1, eventDate: startDate, trackName: "Spa", races: [],
  };
  const context: EventMatchContext = { event, startDate, endDate, events: [event], drivers: [], users: [], reports: [] };
  const messages: DiscordMessage[] = [{
    id: "123", content: "Channel chat", timestamp: startDate, url: "https://discord.com/channels/1/2/123",
    authorId: "100001", authorUsername: "racer", mentions: [{ id: "100002", username: "other-racer" }],
  }];
  const runAction = mock(async () => ({ messages, truncated: true }));
  const runMutation = mock();
  const actionCtx = {
    runQuery: async (_reference: unknown, args: { sessionToken?: string }) =>
      args.sessionToken === STAFF_SESSION_TOKEN ? "staff" : context,
    runAction, runMutation,
  } as unknown as ActionCtx;
  const args = { eventId, sessionToken: STAFF_SESSION_TOKEN, useAI: false };
  try {
    const withMessages = await processSelfReportsForEvent._handler(actionCtx, { ...args, includeMessages: true });
    expect(withMessages.fetchedChannelBatch).toEqual({ messages, truncated: true, startDate, endDate });
    expect(withMessages.truncated).toBe(true);
    const withoutMessages = await processSelfReportsForEvent._handler(actionCtx, args);
    expect(withoutMessages.fetchedChannelBatch).toBeUndefined();

    const reanalyzed = await analyzeSelfReportMessages._handler(actionCtx, {
      ...args, messages, truncated: true, autoLink: true, minConfidence: 2,
    });
    expect(reanalyzed).toMatchObject({ totalMessages: 1, truncated: true, linked: [] });
    expect(runAction).toHaveBeenCalledTimes(2);
    expect(runMutation).not.toHaveBeenCalled();
    const pasted = await analyzeSelfReportMessages._handler(actionCtx, { ...args, messages });
    expect(pasted.truncated).toBe(false);
  } finally { /* no external Discord request is expected */ }
});

it("validates the link destination and rejects selections from before a report correction", async () => {
  const { ctx, docs } = fixture();
  const link = (linkSelfReportVerified as any)._handler;
  await expect(link(ctx, { ...linkArgs, expectedRaceId: "old-race" })).rejects.toThrow("incident changed");
  await expect(link(ctx, { ...linkArgs, expectedEventId: "old-event" })).rejects.toThrow("incident changed");
  await expect(link(ctx, { ...linkArgs, expectedReportedDriverId: "old-driver" })).rejects.toThrow("incident changed");
  await expect(link(ctx, { ...linkArgs, messageUrl: "https://discord.com.example/channels/0/0/123" }))
    .rejects.toThrow("must point to the selected message");
  await expect(link(ctx, { ...linkArgs, messageUrl: "https://discord.com/channels/0/0/456" }))
    .rejects.toThrow("must point to the selected message");
  expect(docs["report"].selfReportMessageId).toBeUndefined();
});

it.each([true, false])("restores the prior Self Report flag %s on unlink", async (prior) => {
  const { ctx, docs } = fixture();
  const db = ctx as unknown as MutationCtx;
  docs["report"].isSelfReport = prior;
  await linkSelfReportVerified._handler(db, linkArgs);
  expect(docs["report"].isSelfReport).toBe(true);
  expect(docs["report"].selfReportPriorIsSelfReport).toBe(prior);
  await unlinkSelfReportVerified._handler(db, staffArgs);
  expect(docs["report"].isSelfReport).toBe(prior);
  expect(Object.entries(docs["report"]).filter(([key, value]) => key.startsWith("selfReport") && value !== undefined))
    .toEqual([]);
});

it.each([
  { isFinalized: true, status: "pending" },
  { isFinalized: false, status: "finalized" },
])("rejects linking and unlinking finalized reports with state %j", async (finalized) => {
  const { ctx, docs, history } = fixture();
  const db = ctx as unknown as MutationCtx;
  Object.assign(docs["report"], finalized);
  await expect(linkSelfReportVerified._handler(db, linkArgs)).rejects.toThrow("Only open reports can be linked");
  docs["report"].selfReportMessageId = "previously-linked";
  await expect(unlinkSelfReportVerified._handler(db, staffArgs)).rejects.toThrow("Finalized reports cannot be unlinked");
  expect(docs["report"].selfReportMessageId).toBe("previously-linked");
  expect(history).toEqual([]);
});

it("rejects linking and unlinking when the acting steward is involved in the ticket, unless merely filing a staff ticket", async () => {
  const { ctx, docs } = fixture();
  const db = ctx as unknown as MutationCtx;
  docs["report"].reportingUserId = "staff";
  await expect(linkSelfReportVerified._handler(db, linkArgs)).rejects.toThrow("involved in");

  docs["report"].isStewardReported = true;
  await linkSelfReportVerified._handler(db, linkArgs);
  expect(docs["report"].selfReportMessageId).toBe(linkArgs.messageId);
  await unlinkSelfReportVerified._handler(db, staffArgs);
  expect(docs["report"].selfReportMessageId).toBeUndefined();

  docs["report"].reportingUserId = "other-user";
  docs["report"].isStewardReported = false;
  const conflictCtx = {
    db: {
      ...ctx.db,
      query: (table: string) => ({
        withIndex: () => ({
          collect: async () => (table === "drivers" ? [{ _id: "driver", userId: "staff", driverName: "Staff Driver" }] : []),
          first: async () => null,
          unique: async () => null,
        }),
      }),
    },
  } as unknown as MutationCtx;
  await expect(linkSelfReportVerified._handler(conflictCtx, linkArgs)).rejects.toThrow("involved in");
  docs["report"].selfReportMessageId = "existing";
  await expect(unlinkSelfReportVerified._handler(conflictCtx, staffArgs)).rejects.toThrow("involved in");
});

it("anchors historical Discord pagination and reports the presence of a skipped message", async () => {
  const keys = ["DISCORD_SELF_REPORT_CHANNEL_ID", "DISCORD_BOT_TOKEN", "STEWARDSYNC_TEST_MODE"];
  const previous = keys.map((key) => process.env[key]);
  process.env["DISCORD_SELF_REPORT_CHANNEL_ID"] = "42";
  process.env["DISCORD_BOT_TOKEN"] = "test";
  process.env["STEWARDSYNC_TEST_MODE"] = "false";
  const endDate = Date.UTC(2026, 4, 10);
  const startDate = endDate - 3000;
  const discord = spyOn(globalThis, "fetch").mockImplementation(async (request) => {
    const url = new URL(String(request));
    if (!url.pathname.endsWith("/messages")) return Response.json({ guild_id: "43" });
    expect(url.searchParams.get("before")).toBe(((BigInt(endDate + 1) - 1420070400000n) << 22n).toString());
    expect(url.searchParams.get("limit")).toBe("3");
    return Response.json([1, 2, 3].map((index) => ({
      id: String(100 - index), timestamp: new Date(endDate - index * 1000).toISOString(),
      content: "a channel message", author: { id: "7", username: "racer" }, mentions: [],
    })));
  });
  try {
    const result = await (fetchMessagesInDateRange as any)._handler({}, { startDate, endDate, limit: 2 });
    expect(result.truncated).toBe(true);
    expect(result.messages.map((message: { id: string }) => message.id)).toEqual(["98", "99"]);
  } finally {
    discord.mockRestore();
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
});


it("rejects a review submitted from before an incident correction", async () => {
  const { ctx, docs } = fixture();
  docs["report"].incidentChangedAt = 10;
  docs["review"] = { reportId: "report", userId: "staff" };
  for (const review of [createReview, updateReview, updateWithSecondSteward]) {
    await expect((review as any)._handler(withSession(ctx, "staff", "steward"), {
      userId: "staff", reportId: "report", reviewId: "review", expectedIncidentChangedAt: null, isSelfReport: true,
      sessionToken: STAFF_SESSION_TOKEN,
    })).rejects.toThrow("incident changed");
  }
});

it("reads races only for the target event and plausible competing tracks", async () => {
  const { ctx, docs } = fixture();
  const target = { _id: "event", seriesId: "series", trackName: "Spa", eventDate: 1000, eventNumber: 1 };
  docs["event"] = target;
  const events = [
    target,
    { ...target, _id: "spa-again", trackName: "Spa-Francorchamps", eventDate: 2000, eventNumber: 2 },
    { ...target, _id: "monza", trackName: "Monza", eventDate: 3000, eventNumber: 3 },
  ];
  const raceQueries: string[] = [];
  const query = (table: string) => ({
    collect: async () => (table === "series" ? [{ _id: "series", name: "GT3 Sprint", isActive: true }] : []),
    withIndex: (_index: string, filter: (predicate: { eq: (_field: string, id: string) => string }) => string) => ({
      collect: async () => {
        if (table === "events") return events;
        if (table === "races") raceQueries.push(filter({ eq: (_field, id) => id }));
        return [];
      },
    }),
  });
  await (getEventReportsWithDrivers as any)._handler({ db: { ...ctx.db, query } }, {
    currentUserId: "staff", eventId: "event",
  });
  expect(raceQueries).toEqual(["event", "spa-again"]);
});

it("resolves Discord identities and fallbacks against drivers in the event's series", async () => {
  const { ctx, docs } = fixture();
  const timestamp = Date.UTC(2026, 4, 9);
  const target = { _id: "event", seriesId: "series", trackName: "Spa", eventDate: timestamp, eventNumber: 1 };
  const driver = { championshipId: "series" };
  Object.assign(docs, {
    event: target,
    "exact-user": { _id: "exact-user", discordId: "100001" },
    "username-user": { _id: "username-user", discordUsername: "linked_racer" },
    "out-of-series-driver": { _id: "out-of-series-driver", championshipId: "other-series", userId: "exact-user", driverNumber: 34 },
  });
  const rows: Record<string, Record<string, unknown>[]> = {
    series: [
      { _id: "series", name: "GT3 Sprint", isActive: true },
      { _id: "other-series", name: "Git Gud", isActive: true },
      { _id: "archived-series", name: "Old Series", isActive: false },
    ],
    events: [target],
    drivers: [
      docs["out-of-series-driver"],
      { ...driver, _id: "exact-driver", userId: "exact-user" },
      { ...driver, _id: "driver-username", username: " HYP_X. " },
      { ...driver, _id: "user-username", userId: "username-user" },
      { ...driver, _id: "car-number", driverNumber: 34 },
      { ...driver, _id: "guild-nick", officialName: "Alex Fahrer" },
    ],
    reports: [{ ...docs["report"], reportedDriverId: "out-of-series-driver" }],
    races: [{ _id: "race", eventId: "event", raceNumber: 2 }],
  };
  const query = (table: string) => ({
    collect: async () => rows[table] ?? [],
    withIndex: (_index: string, predicate: (q: { eq: (field: string, id: string) => void }) => void) => {
      let matching = rows[table];
      predicate({ eq: (field, id) => { matching = matching.filter((row) => row[field] === id); } });
      return { collect: async () => matching };
    },
  });
  const context = await getEventReportsWithDrivers._handler({ db: { ...ctx.db, query } } as unknown as QueryCtx, {
    currentUserId: "staff" as Id<"users">, eventId: "event" as Id<"events">,
  });
  expect(context.seriesName).toBe("GT3 Sprint");
  expect(context.otherSeriesNames).toEqual(["Git Gud"]);
  expect(context.drivers.map(({ _id }) => _id)).not.toContain("out-of-series-driver");

  const result = await analyzeMessages([{
    id: "123", authorId: "100001", authorUsername: "exact_racer", timestamp, url: "",
    mentions: [{ id: "200002", username: "different_handle", displayName: "Álex Fahrer" }],
    content: [
      "Your Name & Car Number: <@100001>",
      "Name & Car Number of Other Drivers: @hyp_x, @linked_racer, #34, <@!200002>",
      "Race and Race Number: Spa Race 2",
      "Lap Number and Location: Lap 3 Turn 4",
      "Description of Incident: I locked the brakes.",
    ].join("\n"),
  }], context, false);
  expect(result.candidates.map(({ reportingDriver, reportedDriver }) => [reportingDriver.driverId, reportedDriver.driverId]))
    .toEqual([
      ["exact-driver", "driver-username"], ["exact-driver", "user-username"],
      ["exact-driver", "car-number"], ["exact-driver", "guild-nick"],
    ]);
});

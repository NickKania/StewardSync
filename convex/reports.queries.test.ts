import { expect, it, mock } from "bun:test";
import type { Id } from "./_generated/dataModel";
import { getById, getEventExportData, getQueueCounts, list } from "./reports";
import { getEventRundown, getEventTimePenaltySummary } from "./statistics";
import { asActor } from "../tests/session";

const eventId = "event" as Id<"events">;
const report = { _id: "report", eventId, raceId: "race", status: "pending",
  reportingDriverId: "driver", reportedDriverId: "driver", atFaultDriverId: "driver" };

it("uses the compound index and limits reports before hydrating shared documents", async () => {
  const eq = mock((_field: string, _value: string): RangeBuilder => range);
  interface RangeBuilder { eq: typeof eq }
  const range: RangeBuilder = { eq };
  const take = mock(async () => [report, { ...report, _id: "report2" }]);
  const withIndex = mock((index: string, bound: (q: typeof range) => unknown) => {
    bound(range);
    return { order: () => ({ take }) };
  });
  const get = mock(async (id: string) => id === "driver" ? { _id: id } : null);
  const query = mock((_table: string) => ({ withIndex }));
  const result = await asActor(list)._handler({ db: { query, get } }, {
    eventId, status: "pending", limit: 2,
  });

  expect(withIndex.mock.calls[0][0]).toBe("by_event_and_status");
  expect(range.eq.mock.calls).toEqual([["eventId", "event"], ["status", "pending"]]);
  expect(take).toHaveBeenCalledWith(2);
  expect(query.mock.calls).toEqual([["reports"]]);
  expect(get.mock.calls).toEqual([["actor"], ["driver"], ["event"], ["race"]]);
  expect(result).toHaveLength(2);
});

it("counts each queue using a status index range", async () => {
  const eq = mock((_field: string, status: string) => status);
  const withIndex = mock((_index: string, bound: (q: { eq: typeof eq }) => unknown) => ({
    collect: async () => bound({ eq }) === "pending" ? [report, report] : [report],
  }));
  const result = await asActor(getQueueCounts)._handler({
    db: { query: () => ({ withIndex }) },
  }, {});

  expect(withIndex.mock.calls.map(([index]) => index)).toEqual(["by_status", "by_status"]);
  expect(eq.mock.calls).toEqual([["status", "pending"], ["status", "reviewed"]]);
  expect(result).toEqual({ pending: 2, readyForFinalization: 1 });
});

it("reads event reports once and keeps each rundown row with its race", async () => {
  const query = mock((table: string) => ({
    withIndex: () => ({
      collect: async () => table === "races"
        ? [{ _id: "otherRace", raceNumber: 2 }, { _id: "race", raceNumber: 1 }]
        : [{ ...report, status: "finalized", isNoDriverAtFault: true, reportId: 7 }],
    }),
  }));
  const result = await asActor(getEventRundown)._handler({
    db: { get: async () => ({ _id: "event" }), query },
  }, { eventId });

  expect(query.mock.calls).toEqual([["races"], ["reports"]]);
  expect(result.map((race) =>
    race.reports.map((row) => row.reportId))).toEqual([[7], []]);
});

it("filters driver report access and never returns staff notes or reviews through nested records", async () => {
  const records = new Map<string, object>([
    ["mine", { _id: "mine", reportingUserId: "self", reportedDriverId: "rival",
      status: "pending", description: "My report", officialNotes: "internal", selfReportSnippet: "sensitive" }],
    ["other", { _id: "other", reportingUserId: "other-user", reportedDriverId: "rival", status: "pending" }],
    ["linked", { _id: "linked", reportingUserId: "other-user", reportedDriverId: "my-driver", status: "finalized",
      appliedPenalty: "other-user", officialNotes: "internal", reportingDriverId: "rival" }],
    ["other-user", { _id: "other-user", discordUsername: "private-handle", note: "internal", discordId: "100" }],
    ["rival", { _id: "rival", note: "private", steamId: "private", userId: "other-user" }],
  ]);
  const ctx = { db: {
    get: async (id: string) => records.get(id) ?? null,
    normalizeId: () => null,
    query(table: string) {
      if (table !== "drivers") throw new Error("Driver details must not read staff reviews");
      return { withIndex: () => ({ collect: async () => [{ _id: "my-driver" }] }) };
    },
  } };
  const read = (reportId: string) => asActor(getById, "self", "driver")._handler(ctx, { reportId: reportId as Id<"reports"> });
  expect(await read("other")).toBeNull();
  expect(await read("mine")).toMatchObject({ description: "My report", reviews: [] });
  const linked = await read("linked");
  expect(linked).toMatchObject({ reviews: [], appliedPenaltyObj: null });
  for (const result of [await read("mine"), linked]) {
    expect(JSON.stringify(result)).not.toMatch(/officialNotes|selfReportSnippet|private|internal|discordId|steamId/);
  }
});

it("collects only finalized event reports for the time penalty summary", async () => {
  const penaltyReport = { ...report, appliedPenalty: "penalty" };
  const reports = [
    ...["pending", "reviewed", "rejected", "finalized"].map((status) => ({
      ...penaltyReport, _id: status, status,
    })),
    { ...penaltyReport, _id: "other", eventId: "otherEvent", status: "finalized" },
  ];
  const documents = new Map<string, unknown>([
    ["event", { seriesId: "series" }],
    ["driver", { championshipId: "series", driverName: "Alex", driverNumber: 9 }],
    ["penalty", { timePenalty: 5 }],
  ]);
  const reads: string[] = [];
  let rows = reports;
  const range = {
    eq(field: "eventId" | "status", value: string) {
      rows = rows.filter((row) => row[field] === value);
      return this;
    },
  };
  const withIndex = mock((_index: string, bound: (q: typeof range) => unknown) => {
    bound(range);
    return {
      collect: async () => {
        reads.push(...rows.map((row) => row._id));
        return rows;
      },
    };
  });
  const query = (table: string) => table === "races"
    ? { withIndex: () => ({ collect: async () => [{ _id: "race", raceNumber: 1 }] }) }
    : { withIndex };
  const result = await asActor(getEventTimePenaltySummary)._handler({
    db: { query, get: async (id: string) => documents.get(id), normalizeId: (_table: string, id: string) => id },
  }, { eventId });

  expect(result).toEqual([{
    raceId: "race" as Id<"races">, raceNumber: 1, raceName: "Race 1",
    driverPenalties: [{
      driverId: "driver" as Id<"drivers">, driverName: "Alex", driverClass: "", carNumber: 9,
      totalTimePenaltySeconds: 5,
    }],
  }]);
  expect(reads).toEqual(["finalized"]);
  expect(withIndex.mock.calls[0][0]).toBe("by_event_and_status");
});

for (const [name, status, reportDriver, reviewDriver, expected] of [
  ["latest current review", "reviewed", "original", "alternate", "alternate"],
  ["report fallback", "reviewed", "original", undefined, "original"],
  ["reported driver fallback", "reviewed", undefined, undefined, "driver"],
  ["final ruling", "finalized", "original", "alternate", "original"],
  ["no fault review", "reviewed", "original", "alternate", null],
  ["no fault ruling", "finalized", "original", "alternate", null],
] as const) {
  it(`exports event penalties according to the ${name}`, async () => {
    const tables: Record<string, object[]> = {
      reports: [{ ...report, status, atFaultDriverId: reportDriver, appliedPenalty: "penalty",
        isNoDriverAtFault: name === "no fault ruling" }],
      reviews: [
        { reviewDate: 1, recommendedPenalty: "penalty", atFaultDriverId: "older" },
        { reviewDate: 2, recommendedPenalty: "penalty", atFaultDriverId: reviewDriver,
          isNoDriverAtFault: name === "no fault review" },
        { reviewDate: 3, assessedReportedDriverId: "previous", atFaultDriverId: "stale" },
      ],
      races: [],
    };
    const db = {
      query: (table: string) => ({ withIndex: () => ({ collect: async () => tables[table] }) }),
      normalizeId: (_table: string, id: string) => id,
      get: async (id: string) => {
        if (id === "event") return { seriesId: "series" };
        if (id === "penalty") return { timePenalty: 5 };
        return { championshipId: "series", driverName: id };
      },
    };
    const rows = await asActor(getEventExportData)._handler({ db }, { eventId });
    expect(rows).toEqual(expected === null ? [] : [
      expect.objectContaining({ driverName: expected, timePenaltySeconds: 5 }),
    ]);
  });
}

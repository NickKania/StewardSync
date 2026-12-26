import { expect, it, mock } from "bun:test";
import { getQueueCounts, list, listDashboard } from "./reports";
import { getEventRundown } from "./statistics";
import type { QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

const report = { _id: "report", eventId: "event", raceId: "race", status: "pending",
  reportingDriverId: "driver", reportedDriverId: "driver", atFaultDriverId: "driver" };

it("uses the compound index and limits reports before hydrating shared documents", async () => {
  const range = { eq: mock((_field: string, _value: string) => range) };
  const take = mock(async () => [report, { ...report, _id: "report2" }]);
  const withIndex = mock((index: string, bound: (q: typeof range) => unknown) => {
    bound(range);
    return { order: () => ({ take }) };
  });
  const get = mock(async (id: string) => id === "driver" ? { _id: id } : null);
  const query = mock((_table: string) => ({ withIndex }));
  const result = await (list as any)._handler({ db: { query, get } }, {
    eventId: "event", status: "pending", limit: 2,
  });

  expect(withIndex.mock.calls[0][0]).toBe("by_event_and_status");
  expect(range.eq.mock.calls).toEqual([["eventId", "event"], ["status", "pending"]]);
  expect(take).toHaveBeenCalledWith(2);
  expect(query.mock.calls).toEqual([["reports"]]);
  expect(get.mock.calls).toEqual([["driver"], ["event"], ["race"]]);
  expect(result).toHaveLength(2);
});

it("counts each queue using a status index range", async () => {
  const eq = mock((_field: string, status: string) => status);
  const withIndex = mock((_index: string, bound: (q: { eq: typeof eq }) => unknown) => ({
    collect: async () => bound({ eq }) === "pending" ? [report, report] : [report],
  }));
  const result = await (getQueueCounts as any)._handler({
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
  const result = await (getEventRundown as any)._handler({
    db: { get: async () => ({ _id: "event" }), query },
  }, { eventId: "event" });

  expect(query.mock.calls).toEqual([["races"], ["reports"]]);
  expect(result.map((race: { reports: { reportId: number }[] }) =>
    race.reports.map((row) => row.reportId))).toEqual([[7], []]);
});

async function dashboardFixture(limit?: number) {
  const rows = [
    { ...report, _id: "reviewed", status: "reviewed" },
    { ...report, _id: "newest" },
    { ...report, _id: "missing", eventId: "deleted" },
    { ...report, _id: "other", eventId: "otherEvent" },
    { ...report, _id: "second" },
    ...Array.from({ length: 95 }, (_, i) => ({ ...report, _id: `older-${i}` })),
  ];
  let consumed = 0;
  const ordered = {
    async *[Symbol.asyncIterator]() {
      for (const row of rows) {
        consumed++;
        yield row;
      }
    },
    async collect() {
      const all = [];
      for await (const row of this) all.push(row);
      return all;
    },
  };
  const order = mock(() => ordered);
  const withIndex = mock(() => ({ order }));
  const query = mock(() => ({ withIndex }));
  const documents = new Map<string, object>([
    ["event", { seriesId: "series", eventNumber: 1, trackName: "Spa" }],
    ["otherEvent", { seriesId: "otherSeries" }],
    ["series", { name: "GT" }],
  ]);
  const get = mock(async (id: string) => documents.get(id) ?? null);
  const result = await listDashboard._handler({ db: { query, get } } as unknown as QueryCtx, {
    seriesId: "series" as Id<"series">,
    status: "pending",
    limit,
  });

  expect(query).toHaveBeenCalledWith("reports");
  expect(withIndex).toHaveBeenCalledWith("by_date");
  expect(order).toHaveBeenCalledWith("desc");
  return { consumed, ids: result.map((row: { _id: string }) => row._id) };
}

it("stops after two dashboard matches, skipping wrong status, missing event and other series", async () => {
  const { ids, consumed } = await dashboardFixture(2);
  expect(ids).toEqual(["newest", "second"]);
  expect(consumed).toBe(5);
});

it("returns every dashboard match when the limit is omitted or zero", async () => {
  for (const limit of [undefined, 0]) {
    const { ids, consumed } = await dashboardFixture(limit);
    expect(consumed).toBe(100);
    expect(ids).toHaveLength(97);
    expect(ids.at(-1)).toBe("older-94");
  }
});

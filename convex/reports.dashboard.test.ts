import { expect, it, mock } from "bun:test";
import { listDashboard } from "./reports";
import { asActor } from "../tests/session";
import type { Id } from "./_generated/dataModel";

const report = { eventId: "event", status: "pending" };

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
  const result = await asActor(listDashboard)._handler({ db: { query, get } }, {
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

it("rejects driver sessions before querying dashboard reports", async () => {
  const query = mock(() => {});
  await expect(asActor(listDashboard, "driver", "driver")._handler({ db: { query } }, {}))
    .rejects.toThrow("Staff access required");
  expect(query).not.toHaveBeenCalled();
});

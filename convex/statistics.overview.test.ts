import { expect, it } from "bun:test";
import type { RegisteredQuery } from "convex/server";
import { listBySeries } from "./seriesPenalties";
import { getSeriesLicensePointsWithPenalties, getSeriesOverview } from "./statistics";

const seriesId = "winter";
const tables = {
  series: [{ _id: seriesId, name: "Winter" }],
  drivers: ["am", "pro"].map((driverClassId) => ({
    _id: driverClassId + "-driver", championshipId: seriesId, driverName: driverClassId, driverClassId,
  })),
  events: [{ _id: "event", seriesId }],
  reports: [{ _id: "report", eventId: "event", status: "finalized", atFaultDriverId: "pro-driver", appliedPenalty: "contact" }],
  penalties: [{ _id: "contact", licensePoints: 5 }],
  driverClasses: [{ _id: "pro", displayName: "Pro" }, { _id: "am", displayName: "Am" }],
  seriesPenalties: [
    { _id: "warning", seriesId, penaltyName: "Warning", penaltyDescription: "Review" },
    { _id: "ban", seriesId, penaltyName: "Ban", penaltyDescription: "Miss a race" },
  ],
  seriesPenaltyThresholds: [
    { _id: "t1", seriesPenaltyId: "warning", threshold: 5, driverClassIds: ["pro", "gone", "am"] },
    { _id: "t2", seriesPenaltyId: "warning", threshold: 3, driverClassIds: ["pro"] },
    { _id: "t3", seriesPenaltyId: "ban", threshold: 10, driverClassIds: ["gone"] },
  ],
  driverSeriesPenalties: [
    { _id: "assigned", seriesId, driverId: "pro-driver", seriesPenaltyId: "warning", seriesPenaltyThresholdId: "t2" },
  ],
};

function fixture() {
  const metrics = { calls: 0, collects: 0, gets: 0, documents: 0, bytes: 0 };
  const documents = Object.values(tables).flat();
  const db = {
    async get(id: string) {
      metrics.gets++;
      const doc = documents.find((row) => row._id === id);
      if (doc) metrics.documents++;
      return doc ?? null;
    },
    query(table: keyof typeof tables) {
      let rows: Record<string, unknown>[] = tables[table];
      const range = {
        eq(field: string, value: string) {
          rows = rows.filter((row) => row[field] === value);
          return range;
        },
      };
      return {
        withIndex(_index: string, bind: (q: typeof range) => unknown) {
          bind(range);
          return { collect: async () => {
            metrics.collects++;
            metrics.documents += rows.length;
            return rows;
          } };
        },
      };
    },
  };

  async function run<Args extends Record<string, unknown>, Result>(query: RegisteredQuery<"public", Args, Result>) {
    metrics.calls++;
    const result = await (query as unknown as {
      _handler(ctx: { db: typeof db }, args: { seriesId: string }): Result;
    })._handler({ db }, { seriesId });
    metrics.bytes += Buffer.byteLength(JSON.stringify(result));
    return result;
  }
  return { run, metrics };
}

it("shares definitions and class reads while preserving points and legend order", async () => {
  const before = fixture();
  const [points, rules] = await Promise.all([
    before.run(getSeriesLicensePointsWithPenalties), before.run(listBySeries),
  ]);
  const after = fixture();
  const overview = await after.run(getSeriesOverview);
  expect(overview.points).toEqual(points);
  expect(overview.points.map((row) => row.totalLicensePoints)).toEqual([5, 0]);
  expect(overview.points[0].eligibleSeriesPenalties).toMatchObject([
    { driverClasses: ["Pro", "Unknown", "Am"], threshold: 5 },
  ]);
  expect(overview.legend).toEqual(rules.map(({ penaltyName, thresholds }) => ({
    penaltyName,
    thresholds: thresholds.map(({ threshold, driverClassObjects }) => ({
      threshold,
      classNames: driverClassObjects.map((dc) => dc?.displayName).filter((name): name is string => Boolean(name)),
    })),
  })));
  expect(after.metrics).toMatchObject({ calls: 1, collects: 7, gets: 4, documents: 13 });
  expect(after.metrics.bytes).toBeLessThan(before.metrics.bytes);
  if (process.env.MEASURE_OVERVIEW) console.log({ before: before.metrics, after: after.metrics });
});

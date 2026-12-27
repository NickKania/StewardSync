import { expect, it } from "bun:test";
import type { RegisteredQuery } from "convex/server";
import { asActor } from "../tests/session";
import type { Id } from "./_generated/dataModel";
import { listBySeries } from "./seriesPenalties";
import { getEventRundown, getEventTimePenaltySummary, getSeriesLicensePointsWithPenalties, getSeriesOverview } from "./statistics";

const seriesId = "winter" as Id<"series">;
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

function fixture(role = "steward", overrides: Record<string, Record<string, unknown>[]> = {}) {
  const data: Record<string, Record<string, unknown>[]> = { ...tables, ...overrides };
  const metrics = { calls: 0, collects: 0, gets: 0, documents: 0, bytes: 0 };
  const documents = Object.values(data).flat();
  const db = {
    normalizeId: (table: string, id: string) => data[table].some((doc) => doc._id === id) ? id : null,
    async get(id: string) {
      if (id === "legacy text" || id === "foreign") throw new Error("Invalid penalty lookup");
      // Exclude session fixture lookups from domain read counts.
      if (id === "actor") return null;
      metrics.gets++;
      const doc = documents.find((row) => row._id === id);
      if (doc) metrics.documents++;
      return doc ?? null;
    },
    query(table: string) {
      let rows: Record<string, unknown>[] = data[table];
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

  async function run<Result>(query: RegisteredQuery<"public", { seriesId: Id<"series">; sessionToken: string }, Result>) {
    metrics.calls++;
    const result: Awaited<Result> = await asActor(query, "actor", role)._handler({ db }, { seriesId });
    metrics.bytes += Buffer.byteLength(JSON.stringify(result));
    return result;
  }
  return { run, metrics, db };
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

it("denies drivers access to both statistics queries before reading series data", async () => {
  const { run, metrics } = fixture("driver");
  await expect(run(getSeriesLicensePointsWithPenalties)).rejects.toThrow("Staff access required");
  await expect(run(getSeriesOverview)).rejects.toThrow("Staff access required");
  expect(metrics).toMatchObject({ collects: 0, gets: 0 });
});

const eventArgs = { eventId: "event" as Id<"events"> };
const race = { _id: "race", eventId: "event", raceNumber: 1 };

it("ignores legacy and foreign penalty strings in points, rundown and time totals", async () => {
  const values = ["contact", "legacy text", "foreign"];
  const finalized = values.map((appliedPenalty, index) => ({
    ...tables.reports[0], raceId: race._id, _id: "final" + index, appliedPenalty,
  }));
  const reviewed = values.map((_, index) => ({
    _id: "reviewed" + index, eventId: "event", raceId: race._id, status: "reviewed", reportedDriverId: "pro-driver",
  }));
  const { run, db } = fixture("steward", {
    races: [race],
    users: [{ _id: "foreign", name: "Private name" }],
    reports: [...finalized, ...reviewed],
    reviews: reviewed.map((report, i) => ({ reportId: report._id, recommendedPenalty: values[i] })),
    penalties: [{ ...tables.penalties[0], name: "Contact", timePenalty: 10 }],
  });
  const points = await run(getSeriesLicensePointsWithPenalties);
  expect(points.map((row) => row.totalLicensePoints)).toEqual([5, 0]);
  const [rundown] = await asActor(getEventRundown)._handler({ db }, eventArgs);
  expect(rundown.reports.map((row) => row.penaltyName)).toEqual(["Contact", null, null, "Contact", null, null]);
  const [summary] = await asActor(getEventTimePenaltySummary)._handler({ db }, eventArgs);
  expect(summary.driverPenalties).toMatchObject([{ driverId: "pro-driver", totalTimePenaltySeconds: 10 }]);
});

it("uses review fault before report fallbacks and filters mismatched series", async () => {
  const reports = ["review", "report", "reported", "none", "mismatch"].map((_id, index) => ({
    _id, eventId: "event", raceId: race._id, status: "reviewed", reportedDriverId: "am-driver",
    atFaultDriverId: index === 0 ? "am-driver" : index === 1 ? "pro-driver" : undefined,
  }));
  const { db } = fixture("steward", {
    races: [race], reports,
    drivers: [
      ...tables.drivers.map((driver) => ({ ...driver, driverNumber: 42 })),
      { _id: "outside", championshipId: "summer" },
    ],
    reviews: reports.map(({ _id }) => ({
      reportId: _id, recommendedPenalty: "contact", isNoDriverAtFault: _id === "none",
      atFaultDriverId: _id === "mismatch" ? "outside" : _id === "review" ? "pro-driver" : undefined,
    })),
  });
  const [rundown] = await asActor(getEventRundown)._handler({ db }, eventArgs);
  expect(rundown.reports.map((row) => row.driverId)).toEqual(["pro-driver", "pro-driver", "am-driver", null]);
  expect(rundown.reports[0]).toMatchObject({ carNumber: 42, driverName: "pro", driverClass: "Pro" });
});

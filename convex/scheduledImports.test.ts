import { expect, spyOn, test } from "bun:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { runScheduledImport } from "./scheduledImports";

const seriesId = "series-1";
const failure = "Scheduled import failed for series series-1:";
const offline = new Error("offline");
const counts = { imported: 1, markedInactive: 3 };

for (const scenario of [
  {
    name: "logs only counts on success",
    result: {
      success: true, ...counts,
      results: [{ action: "updated", driverId: "driver-1", name: "Driver 1" }],
    },
    errors: [],
  },
  { name: "logs returned failures", result: { success: false, error: "bad CSV" }, errors: [[failure + " bad CSV"]] },
  { name: "logs thrown errors", result: offline, errors: [[failure, offline]] },
]) {
  test(`scheduled import ${scenario.name} and schedules the next run`, async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    const error = spyOn(console, "error").mockImplementation(() => {});
    const mutations: { name: string; args: { nextRunTime: number } }[] = [];
    const ctx = {
      runQuery: async (ref: FunctionReference<"query", "internal">) => {
        if (getFunctionName(ref) === "events:getForImport") return [];
        expect(getFunctionName(ref)).toBe("series:getForImport");
        return {
          simgridLink: "https://www.thesimgrid.com/championship/123",
          isScheduledImportActive: true, scheduledImportVersion: 4, scheduledImportJobId: "job",
          scheduledImportTime: "12:00", scheduledImportDays: [2],
        };
      },
      runAction: async () => {
        if (scenario.result instanceof Error) throw scenario.result;
        return scenario.result;
      },
      runMutation: async (ref: FunctionReference<"mutation", "internal">, args: { nextRunTime: number }) => {
        mutations.push({ name: getFunctionName(ref), args });
      },
    };
    try {
      const now = Date.now();
      await runScheduledImport._handler(ctx as never, {
        seriesId: seriesId as never, expectedRunTime: now, scheduleVersion: 4,
      });
      expect(error.mock.calls).toEqual(scenario.errors);
      expect(log.mock.calls).toEqual([
        ...(scenario.errors.length ? [] : [["Scheduled import completed for series series-1:", counts]]),
        [expect.stringMatching(/^Next scheduled import for series series-1 at /)],
      ]);
      expect(mutations).toEqual([{
        name: "scheduledImports:scheduleNextRun",
        args: { seriesId, expectedJobId: "job", expectedVersion: 4, nextRunTime: expect.any(Number) },
      }]);
      expect(mutations[0].args.nextRunTime).toBeGreaterThan(now);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });
}

import { describe, expect, it } from "bun:test";
import { getFunctionName } from "convex/server";
import { SESSION_TOKEN, withSession } from "../tests/session";
import { runDriverImport } from "./actions";
import { getOrCreate } from "./driverClasses";
import { importOrUpdateDriver, markInactiveDrivers } from "./drivers";
import {
  cancelScheduledImport, runScheduledImport, scheduleImport, updateScheduleWithNewDates,
} from "./scheduledImports";

describe("Driver import scheduling authorization", () => {
  for (const [name, endpoint] of Object.entries({
    scheduleImport, cancelScheduledImport, updateScheduleWithNewDates,
  })) {
    it(`rejects unauthenticated, mismatched and non-manager ${name} requests`, async () => {
      const args = { currentUserId: "manager", sessionToken: SESSION_TOKEN };
      const invoke = (role: string, input = args) =>
        endpoint._handler(withSession({ db: {} }, "manager", role) as never, input as never);
      await expect(invoke("league_manager", { ...args, sessionToken: "" })).rejects.toThrow(/sign in with Discord/i);
      await expect(invoke("league_manager", { ...args, currentUserId: "other" })).rejects.toThrow("Unauthorized");
      await expect(invoke("head_steward")).rejects.toThrow("Unauthorized");
    });
  }

  for (const role of ["league_manager", "event_manager"]) {
    it(`allows a verified ${role} to schedule and cancel without persisting a credential`, async () => {
      const writes: unknown[] = [];
      const ctx = withSession({
        db: {
          get: async () => ({ simgridLink: "https://www.thesimgrid.com/championship/123" }),
          query: () => ({ withIndex: () => ({ collect: async () => [{ eventDate: Date.now() + 14 * 86400000 }] }) }),
          patch: async (_id: string, fields: unknown) => { writes.push(fields); },
        },
        scheduler: { runAt: async (_time: number, _ref: unknown, args: unknown) => {
          writes.push(args);
          return "job";
        } },
      }, "manager", role);
      const args = { currentUserId: "manager", sessionToken: SESSION_TOKEN, seriesId: "series-1" };
      await scheduleImport._handler(ctx as never, {
        ...args, scheduledImportTime: "09:00", scheduledImportDays: [1],
      } as never);
      await cancelScheduledImport._handler(ctx as never, args as never);
      expect(writes).toHaveLength(3);
      expect(writes[1]).toMatchObject({ isScheduledImportActive: true });
      expect(writes[2]).toMatchObject({ isScheduledImportActive: false });
      expect(JSON.stringify(writes)).not.toContain(SESSION_TOKEN);
    });
  }

  it("keeps roster writes and automated imports inaccessible to clients", () => {
    for (const fn of [importOrUpdateDriver, markInactiveDrivers, getOrCreate, runScheduledImport, runDriverImport]) {
      expect(fn.isInternal).toBe(true);
    }
  });

  it("routes a scheduled job through the internal import entry point", async () => {
    const actions: Array<{ name: string; args: unknown }> = [];
    const ctx = {
      runQuery: async () => ({
        isScheduledImportActive: true, simgridLink: "https://www.thesimgrid.com/championship/123",
      }),
      runAction: async (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
        actions.push({ name: getFunctionName(reference), args });
        return { success: true };
      },
    };
    const job = runScheduledImport as unknown as {
      _handler: (context: typeof ctx, args: unknown) => Promise<void>;
    };
    await job._handler(ctx, { seriesId: "series-1", expectedRunTime: Date.now() });
    expect(actions).toEqual([{
      name: "actions:runDriverImport",
      args: { championshipId: "series-1", simgridChampionshipId: "123" },
    }]);
  });
});

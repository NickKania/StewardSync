import { withSession, SESSION_TOKEN } from "../tests/session";
import { describe, expect, it } from "bun:test";
import { authorizeSimGridImport } from "./actions";
import { create as createDriver } from "./drivers";
import { createDriverMeetingThread } from "./driverMeetingThreads";
import { create, createBySteward, finalize, markAsReviewed, reject, updateFinalizedDecision } from "./reports";
import { create as createReview, remove, update, updateWithSecondSteward } from "./reviews";
import { cancelScheduledImport, scheduleImport, updateScheduleWithNewDates } from "./scheduledImports";

function fixture(role: string, report: Record<string, unknown> = {}) {
  const writes: string[] = [];
  const ctx = {
    db: {
      get: async (id: string) => {
        switch (id) {
          case "actor": return { roleId: "role" };
          case "role": return { name: role };
          case "review": return { userId: "author", reportId: "report" };
          case "report": return { isFinalized: false, ...report };
          case "event": return { seriesId: "series" };
          case "own-driver": return { userId: "actor", championshipId: "series" };
          case "finalized-report": return { isFinalized: true, ...report };
          case "series": return { isScheduledImportActive: true };
          default: return null;
        }
      },
      query: (table: string) => ({
        withIndex: () => ({
          collect: async () => table === "drivers" ? [{ _id: "own-driver", userId: "actor" }] : [],
        }),
      }),
      patch: async (id: string) => { writes.push(id); },
      delete: async (id: string) => { writes.push(id); },
      insert: async (table: string) => {
        writes.push(table);
        return "new-driver";
      },
    },
  };
  return { ctx: withSession(ctx, "actor", role), writes };
}

function invoke(endpoint: unknown, ctx: ReturnType<typeof fixture>["ctx"], args: Record<string, unknown>) {
  const { _handler } = endpoint as {
    _handler: (context: typeof ctx, args: Record<string, unknown>) => Promise<unknown>;
  };
  return _handler(ctx, { sessionToken: SESSION_TOKEN, ...args });
}

describe("mutation and import authorization", () => {
  const actorArgs = {
    currentUserId: "actor",
    userId: "actor",
    reportingUserId: "actor",
    reportId: "report",
    reviewId: "review",
  };

  for (const [name, endpoint] of Object.entries({
    createBySteward, finalize, markAsReviewed, reject, createReview, remove,
    update, updateWithSecondSteward, createDriver, scheduleImport,
    cancelScheduledImport, updateScheduleWithNewDates, authorizeSimGridImport,
  })) {
    it(`rejects a driver calling ${name} before writing`, async () => {
      const { ctx, writes } = fixture("driver");
      await expect(invoke(endpoint, ctx, actorArgs)).rejects.toThrow("Unauthorized");
      expect(writes).toEqual([]);
    });
  }

  it("rejects a mismatched reporting user", async () => {
    const { ctx, writes } = fixture("driver");
    await expect(invoke(create, ctx, { reportingUserId: "missing" })).rejects.toThrow("Unauthorized");
    expect(writes).toEqual([]);
  });

  for (const [name, endpoint] of Object.entries({ remove, update, updateWithSecondSteward })) {
    it(`rejects a non-author steward calling ${name}`, async () => {
      const { ctx, writes } = fixture("steward");
      await expect(invoke(endpoint, ctx, actorArgs)).rejects.toThrow("Unauthorized");
      expect(writes).toEqual([]);
    });
  }

  const ruling = { userId: "actor", reportId: "finalized-report",
    finalDecision: "Revised", appliedPenalty: "penalty", officialNotes: "" };

  for (const role of ["head_steward", "league_manager"]) {
    for (const [field, id] of Object.entries({
      reportingUserId: "actor", reportingDriverId: "own-driver", reportedDriverId: "own-driver",
    })) {
      it(`blocks ${role} from rejecting or editing an incident involving their ${field}`, async () => {
        const { ctx, writes } = fixture(role, { [field]: id });
        await expect(invoke(reject, ctx, { ...actorArgs, finalDecision: "Duplicate" }))
          .resolves.toMatchObject({ success: false, error: expect.stringContaining("involved") });
        await expect(invoke(updateFinalizedDecision, ctx, ruling))
          .resolves.toMatchObject({ success: false, error: expect.stringContaining("involved") });
        expect(writes).toEqual([]);
      });
    }
  }

  for (const existing of [true, false]) {
    it(`blocks edits involving the actor as the ${existing ? "existing" : "new"} at-fault driver`, async () => {
      const { ctx, writes } = fixture("head_steward", {
        eventId: "event", atFaultDriverId: existing ? "own-driver" : undefined,
      });
      await expect(invoke(updateFinalizedDecision, ctx, {
        ...ruling, atFaultDriverId: existing ? undefined : "own-driver", isNoDriverAtFault: existing,
      })).resolves.toMatchObject({ success: false, error: expect.stringContaining("involved") });
      expect(writes).toEqual([]);
    });
  }

  it("allows an uninvolved league manager to edit a finalized decision", async () => {
    const { ctx, writes } = fixture("league_manager");
    await expect(invoke(updateFinalizedDecision, ctx, ruling))
      .resolves.toEqual({ success: true, data: "finalized-report" });
    expect(writes).toContain("finalized-report");
  });

  const incident = { reportingUserId: "actor", eventId: "event", raceId: "race",
    reportedDriverId: "other", lap: "2", turn: "4", incidentDescription: "Contact",
    recommendedPenalty: "penalty", isAdjusted: true };

  for (const adjustedReason of [undefined, "", "  "]) {
    it(`writes nothing for an adjusted incident with reason ${JSON.stringify(adjustedReason)}`, async () => {
      const { ctx, writes } = fixture("steward");
      await expect(invoke(createBySteward, ctx, { ...incident, adjustedReason }))
        .resolves.toMatchObject({ success: false, error: expect.stringContaining("Adjusted reason") });
      expect(writes).toEqual([]);
    });
  }

  it("creates both report and review for a justified adjustment", async () => {
    const { ctx, writes } = fixture("steward");
    await expect(invoke(createBySteward, ctx, { ...incident, adjustedReason: "Mitigating circumstances" }))
      .resolves.toMatchObject({ success: true });
    expect(writes).toEqual(["reports", "reviews"]);
  });

  it("allows a head steward to reject a report and remove another steward's review", async () => {
    const { ctx, writes } = fixture("head_steward");
    await expect(invoke(reject, ctx, { ...actorArgs, finalDecision: "Duplicate report" }))
      .resolves.toEqual({ success: true, data: "report" });
    await invoke(remove, ctx, actorArgs);
    expect(writes).toEqual(["report", "review"]);
  });

  it("allows an event manager to authorize imports and create a driver", async () => {
    const { ctx, writes } = fixture("event_manager");
    await invoke(authorizeSimGridImport, ctx, actorArgs);
    await expect(invoke(createDriver, ctx, { ...actorArgs, driverName: "Test Driver" }))
      .resolves.toBe("new-driver");
    await expect(invoke(cancelScheduledImport, ctx, { ...actorArgs, seriesId: "series" }))
      .resolves.toEqual({ success: true });
    expect(writes).toEqual(["drivers", "series"]);
  });

  for (const [name, endpoint] of Object.entries({
    createBySteward, finalize, markAsReviewed, reject, updateFinalizedDecision,
    createDriverMeetingThread, createReview, remove, update, updateWithSecondSteward,
  })) {
    it(`rejects an event manager calling steward/finalization mutation ${name}`, async () => {
      const { ctx, writes } = fixture("event_manager");
      const args = name === "updateFinalizedDecision" ? { ...actorArgs, reportId: "finalized-report" } : actorArgs;
      await expect(invoke(endpoint, ctx, args)).rejects.toThrow("Unauthorized");
      expect(writes).toEqual([]);
    });
  }
});

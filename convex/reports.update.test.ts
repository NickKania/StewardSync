import { describe, expect, it } from "bun:test";
import { createBySteward, markAsReviewed, update } from "./reports";
import { asActor } from "../tests/session";

const actorRole = (userId: string): string => userId === "leagueManager" ? "league_manager" : userId === "stewardUser" ? "steward" : "driver";
const handler = (ctx: any, args: any) => asActor(update as any, args.currentUserId, actorRole(args.currentUserId))._handler(ctx, args);

const markReviewedHandler = (ctx: any, args: any) => asActor(markAsReviewed as any, args.currentUserId, actorRole(args.currentUserId))._handler(ctx, args);

const baseDocs = (): Record<string, any> => ({
  s1: { _id: "s1" },
  s2: { _id: "s2" },
  e1: { _id: "e1", seriesId: "s1" },
  e2: { _id: "e2", seriesId: "s2" },
  r1: { _id: "r1", eventId: "e1" },
  r2: { _id: "r2", eventId: "e2" },
  dOld: { _id: "dOld", championshipId: "s1" },
  dNew: { _id: "dNew", championshipId: "s1" },
  dOtherSeries: { _id: "dOtherSeries", championshipId: "s2" },
  dLegacy: { _id: "dLegacy" },
  rep1: {
    _id: "rep1",
    reportingUserId: "owner",
    reportedDriverId: "dOld",
    eventId: "e1",
    raceId: "r1",
    isFinalized: false,
    status: "pending",
    description: "original description",
  },
});

const createCtx = (
  overrides: Record<string, any> = {},
  reviews: any[] = [],
) => {
  const docs: Record<string, any> = { ...baseDocs(), ...overrides };
  for (const review of reviews) {
    docs[review._id] = review;
  }
  const inserts: { table: string; doc: any }[] = [];
  const ctx = {
    db: {
      get: async (id: string) => docs[id] ?? null,
      patch: async (id: string, fields: any) => {
        docs[id] = { ...docs[id], ...fields };
      },
      insert: async (table: string, doc: any) => {
        inserts.push({ table, doc });
        return `${table}-${inserts.length}`;
      },
      query: (table: string) => table === "drivers" ? {
        withIndex: (_name: string, filter: (q: { eq(field: string, value: string): string }) => string) => {
          const userId = filter({ eq: (_, value) => value });
          return { collect: async () => Object.values(docs).filter(doc => doc.userId === userId) };
        },
      } : ({
        withIndex: (_name: string, _fn: any) => ({
          collect: async () => reviews.map((review) => docs[review._id]),
        }),
      }),
    },
  };
  return { ctx, docs, inserts };
};

describe("reports.update reportedDriverId", () => {
  it("persists a changed reported driver for a league manager", async () => {
    const { ctx, docs } = createCtx();

    await handler(ctx, {
      currentUserId: "leagueManager",
      reportId: "rep1",
      reportedDriverId: "dNew",
    });

    expect(docs["rep1"].reportedDriverId).toBe("dNew");
  });

  it("rejects the reporting user (edits are league-manager only)", async () => {
    const { ctx, docs } = createCtx();

    await expect(
      handler(ctx, {
        currentUserId: "owner",
        reportId: "rep1",
        reportedDriverId: "dNew",
      }),
    ).rejects.toThrow("Unauthorized");
    await expect(
      handler(ctx, {
        currentUserId: "stewardUser",
        reportId: "rep1",
        description: "steward edit attempt",
      }),
    ).rejects.toThrow("Unauthorized");

    expect(docs["rep1"].reportedDriverId).toBe("dOld");
    expect(docs["rep1"].description).toBe("original description");
  });

  it("rejects an unrelated driver changing the reported driver", async () => {
    const { ctx, docs } = createCtx();

    await expect(
      handler(ctx, {
        currentUserId: "otherDriver",
        reportId: "rep1",
        reportedDriverId: "dNew",
      }),
    ).rejects.toThrow("Unauthorized");

    expect(docs["rep1"].reportedDriverId).toBe("dOld");
  });

  it("allows an unrelated edit that resends an unchanged legacy driver", async () => {
    const { ctx, docs } = createCtx({
      rep1: {
        _id: "rep1",
        reportingUserId: "owner",
        reportedDriverId: "dLegacy",
        eventId: "e1",
        raceId: "r1",
        isFinalized: false,
        status: "pending",
        description: "original description",
      },
    });

    await handler(ctx, {
      currentUserId: "leagueManager",
      reportId: "rep1",
      reportedDriverId: "dLegacy",
      description: "edited description",
    });

    expect(docs["rep1"].description).toBe("edited description");
    expect(docs["rep1"].reportedDriverId).toBe("dLegacy");
  });

  it("rejects changing to a driver from another series", async () => {
    const { ctx, docs } = createCtx();

    await expect(
      handler(ctx, {
        currentUserId: "leagueManager",
        reportId: "rep1",
        reportedDriverId: "dOtherSeries",
      }),
    ).rejects.toThrow(
      "Reported driver must belong to the report event's series",
    );

    expect(docs["rep1"].reportedDriverId).toBe("dOld");
  });

  it("allows simultaneous event and driver change into the new series", async () => {
    const { ctx, docs } = createCtx();

    await handler(ctx, {
      currentUserId: "leagueManager",
      reportId: "rep1",
      eventId: "e2",
      raceId: "r2",
      reportedDriverId: "dOtherSeries",
    });

    expect(docs["rep1"].reportedDriverId).toBe("dOtherSeries");
    expect(docs["rep1"].eventId).toBe("e2");
  });

  it("rejects moving to another series while keeping a driver from the old series", async () => {
    const { ctx } = createCtx();

    await expect(
      handler(ctx, {
        currentUserId: "leagueManager",
        reportId: "rep1",
        eventId: "e2",
        raceId: "r2",
        reportedDriverId: "dOld",
      }),
    ).rejects.toThrow(
      "Reported driver must belong to the report event's series",
    );
  });

  it("keeps reviewed status and audits a target change", async () => {
    const { ctx, docs, inserts } = createCtx({
      rep1: {
        _id: "rep1",
        reportingUserId: "owner",
        reportedDriverId: "dOld",
        eventId: "e1",
        raceId: "r1",
        isFinalized: false,
        status: "reviewed",
        description: "original description",
      },
    });

    await handler(ctx, {
      currentUserId: "leagueManager",
      reportId: "rep1",
      reportedDriverId: "dNew",
    });

    expect(docs["rep1"].status).toBe("reviewed");
    const audit = inserts.find((i) => i.table === "changeHistory");
    expect(audit?.doc.fieldName).toBe("reportedDriverId");
    expect(audit?.doc.fromValue).toBe("dOld");
    expect(audit?.doc.toValue).toBe("dNew");
    expect(audit?.doc.changedByUserId).toBe("leagueManager");
  });

  it("backfills legacy reviews with the previous driver on a target change", async () => {
    const { ctx, docs } = createCtx(
      {
        rep1: {
          _id: "rep1",
          reportingUserId: "owner",
          reportedDriverId: "dOld",
          eventId: "e1",
          raceId: "r1",
          isFinalized: false,
          status: "reviewed",
          description: "original description",
        },
      },
      [{ _id: "rev1", reportId: "rep1", userId: "reviewerUser" }],
    );

    await handler(ctx, {
      currentUserId: "leagueManager",
      reportId: "rep1",
      reportedDriverId: "dNew",
    });

    expect(docs["rep1"].status).toBe("reviewed");
    expect(docs["rev1"].assessedReportedDriverId).toBe("dOld");
  });

  for (const state of [
    { status: "pending", isFinalized: true },
    { status: "finalized", isFinalized: false },
    { status: "rejected", isFinalized: false },
    { status: "rejected", isFinalized: true },
  ]) {
    it(`prevents marking ${state.status} reports reviewed when isFinalized=${state.isFinalized}`, async () => {
      const report = { ...baseDocs().rep1, ...state };
      const { ctx, docs } = createCtx({ rep1: report }, [{ _id: "review", reportId: "rep1" }]);
      await expect(markReviewedHandler(ctx, { reportId: "rep1", currentUserId: "stewardUser" }))
        .rejects.toThrow("finalized or rejected");
      expect(docs.rep1).toEqual(report);
    });
  }

  it("markAsReviewed counts reviews of a previous reported driver", async () => {
    const { ctx, docs } = createCtx({}, [
      {
        _id: "rev1",
        reportId: "rep1",
        userId: "reviewerUser",
        assessedReportedDriverId: "dOtherSeries",
      },
    ]);

    await markReviewedHandler(ctx, { reportId: "rep1", currentUserId: "stewardUser" });
    expect(docs["rep1"].status).toBe("reviewed");
  });

  it("blocks a target change that would make an existing reviewer the reported driver", async () => {
    const { ctx, docs } = createCtx(
      {
        dNew: { _id: "dNew", championshipId: "s1", userId: "reviewerUser" },
      },
      [{ _id: "rev1", reportId: "rep1", userId: "reviewerUser" }],
    );

    await expect(
      handler(ctx, {
        currentUserId: "leagueManager",
        reportId: "rep1",
        reportedDriverId: "dNew",
      }),
    ).rejects.toThrow("existing review");

    expect(docs["rep1"].reportedDriverId).toBe("dOld");
  });
});

it("invalidates linked evidence and restores the prior flag when the session changes", async () => {
  for (const prior of [false, true]) {
    const { ctx, docs, inserts } = createCtx({
      rOther: { _id: "rOther", eventId: "e1" },
      rep1: {
        ...baseDocs()["rep1"], isSelfReport: true, selfReportPriorIsSelfReport: prior,
        selfReportMessageId: "123", selfReportMessageUrl: "https://discord.com/channels/0/0/123",
        selfReportCandidateId: "123:fingerprint", selfReportSnippet: "private excerpt",
      },
    });

    await handler(ctx, {
      currentUserId: "leagueManager", reportId: "rep1", raceId: "r1", description: "edited description",
    });
    expect(docs["rep1"].selfReportMessageId).toBe("123");
    expect(docs["rep1"].incidentChangedAt).toBeUndefined();

    await handler(ctx, { currentUserId: "leagueManager", reportId: "rep1", raceId: "rOther" });
    expect(docs["rep1"].isSelfReport).toBe(prior);
    expect(docs["rep1"].selfReportMessageId).toBeUndefined();
    expect(docs["rep1"].selfReportCandidateId).toBeUndefined();
    expect(docs["rep1"].incidentChangedAt).toBeNumber();
    expect(inserts.map(({ doc }) => doc.fieldName)).toEqual(prior ? ["selfReportLinked"] : ["isSelfReport", "selfReportLinked"]);
    expect(inserts.at(-1)?.doc).toMatchObject({ fromValue: "true", toValue: "false" });
  }
});

it.each([
  ["reported driver", { reportedDriverId: "dNew" }],
  ["event", { eventId: "anotherEvent", raceId: "anotherRace" }],
] as const)("invalidates linked evidence when the %s changes", async (_field, updates) => {
  const { ctx, docs, inserts } = createCtx({
    anotherEvent: { _id: "anotherEvent", seriesId: "s1" },
    anotherRace: { _id: "anotherRace", eventId: "anotherEvent" },
    rep1: {
      ...baseDocs()["rep1"],
      isSelfReport: true, selfReportPriorIsSelfReport: false,
      selfReportMessageId: "123", selfReportMessageUrl: "https://discord.com/channels/0/0/123",
      selfReportCandidateId: "123:fingerprint", selfReportSnippet: "private excerpt",
      selfReportParsedAt: 100, selfReportMatchReason: "private reason", selfReportMatchConfidence: 0.95,
    },
  });

  await handler(ctx, { currentUserId: "leagueManager", reportId: "rep1", ...updates });

  expect(docs["rep1"]).toMatchObject({ ...updates, isSelfReport: false, incidentChangedAt: expect.any(Number) });
  expect(Object.entries(docs["rep1"]).filter(([key, value]) => key.startsWith("selfReport") && value !== undefined))
    .toEqual([]);
  expect(inserts.map(({ doc }) => doc)).toContainEqual(expect.objectContaining({
    fieldName: "selfReportLinked", fromValue: "true", toValue: "false",
  }));
  expect(JSON.stringify(inserts)).not.toContain("private");
});

describe("reports.createBySteward", () => {
  const actor = asActor(createBySteward, "stewardUser", "steward");
  const createIncident = (ctx: ReturnType<typeof createCtx>["ctx"], secondStewardId: string, isNoDriverAtFault = false) =>
    actor._handler(ctx, {
      reportingUserId: "stewardUser", secondStewardId, reportedDriverId: "dOld",
      eventId: "e1", raceId: "r1", lap: "1", turn: "2", incidentDescription: "contact",
      recommendedPenalty: "pen1", atFaultDriverId: "dNew", isNoDriverAtFault,
    } as Parameters<typeof actor._handler>[1]);

  for (const [secondId, role, reportedOwner, faultOwner, message] of [
    ["stewardUser", "steward", "", "", "different reviewer"],
    ["missing", "", "", "", "not found"],
    ["second", "driver", "", "", "reviewer role"],
    ["second", "event_manager", "", "", "reviewer role"],
    ["second", "steward", "second", "", "reported driver"],
    ["second", "steward", "", "second", "at-fault driver"],
    ["second", "steward", "", "stewardUser", "at-fault driver"],
  ]) {
    it(`rejects ${secondId} (${role}) with reported owner ${reportedOwner} and fault owner ${faultOwner} before inserting`, async () => {
      const { ctx, docs, inserts } = createCtx({ second: { roleId: "role" }, role: { name: role } });
      docs["dOld"].userId = reportedOwner;
      docs["dNew"].userId = faultOwner;
      expect(await createIncident(ctx, secondId)).toMatchObject({
        success: false, error: expect.stringContaining(message),
      });
      expect(inserts).toHaveLength(0);
    });
  }

  it("ignores the second steward's driver when nobody is at fault", async () => {
    const { ctx, docs, inserts } = createCtx({ second: { roleId: "role" }, role: { name: "steward" } });
    docs["dNew"].userId = "second";
    expect(await createIncident(ctx, "second", true)).toMatchObject({ success: true });
    const reviews = inserts.filter(row => row.table === "reviews");
    expect(reviews).toHaveLength(2);
    for (const { doc } of reviews) expect(doc.atFaultDriverId).toBeUndefined();
  });
});

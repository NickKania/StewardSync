import { describe, expect, it } from "bun:test";
import { create, update, updateWithSecondSteward } from "./reviews";
import { asActor } from "../tests/session";

const roleFor = (id: string) => id === "headSteward" ? "head_steward" : "steward";
const createHandler = (ctx: any, args: any) => asActor(create, args.userId, roleFor(args.userId))._handler(ctx, args);
const updateHandler = (ctx: any, args: any) => asActor(update as any, args.userId, roleFor(args.userId))._handler(ctx, args);
const updateSecondHandler = (ctx: any, args: any) => asActor(updateWithSecondSteward as any, args.userId, roleFor(args.userId))._handler(ctx, args);

const makeDb = (seed: Record<string, any[]>) => {
  const tables: Record<string, any[]> = {
    reports: [],
    reviews: [],
    drivers: [],
    events: [],
    changeHistory: [],
    ...seed,
  };
  const byId = new Map<string, any>();
  for (const rows of Object.values(tables)) {
    for (const row of rows) byId.set(row._id, row);
  }
  let seq = 0;

  const evalConstraint = (doc: any, c: any) =>
    String(doc[c.field]) === String(c.value);

  const query = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const builder: any = {
      withIndex: (_name: string, fn: any) => {
        const constraints: any[] = [];
        const q: any = {
          eq: (field: any, value: any) => {
            constraints.push({
              field: typeof field === "string" ? field : field.__field,
              value,
            });
            return q;
          },
          field: (name: string) => ({ __field: name }),
        };
        fn(q);
        rows = rows.filter((doc) =>
          constraints.every((c) => evalConstraint(doc, c)),
        );
        return builder;
      },
      filter: (fn: any) => {
        const q: any = {
          field: (name: string) => ({ __field: name }),
          eq: (a: any, b: any) => ({ __eq: [a, b] }),
        };
        const expr = fn(q);
        rows = rows.filter((doc) => {
          const [a, b] = expr.__eq;
          const left = a?.__field ? doc[a.__field] : a;
          const right = b?.__field ? doc[b.__field] : b;
          return String(left) === String(right);
        });
        return builder;
      },
      collect: async () => rows,
      first: async () => rows[0] ?? null,
    };
    return builder;
  };

  const db = {
    get: async (id: string) => byId.get(id) ?? null,
    patch: async (id: string, fields: any) => {
      const doc = byId.get(id);
      if (!doc) throw new Error(`patch missing ${id}`);
      for (const [k, v] of Object.entries(fields)) {
        if (v === undefined) delete doc[k];
        else doc[k] = v;
      }
    },
    insert: async (table: string, doc: any) => {
      const id = `${table}-${++seq}`;
      const row = { _id: id, ...doc };
      (tables[table] ??= []).push(row);
      byId.set(id, row);
      return id;
    },
    query,
  };
  return { ctx: { db }, tables, byId };
};

const baseReport = {
  _id: "rep1",
  reportingUserId: "reporter",
  reportedDriverId: "dNew",
  eventId: "e1",
  raceId: "r1",
  isFinalized: false,
  status: "pending",
};

const seedBase = (reviews: any[]) => ({
  users: [
    { _id: "stewardB", roleId: "steward" },
    { _id: "stewardC", roleId: "steward" },
    { _id: "reporter", roleId: "steward" },
    { _id: "driverUser", roleId: "driver" },
    { _id: "eventManager", roleId: "event_manager" },
    { _id: "head", roleId: "head_steward" },
    { _id: "manager", roleId: "league_manager" },
  ],
  roles: ["driver", "event_manager", "steward", "head_steward", "league_manager"]
    .map((name) => ({ _id: name, name })),
  reports: [{ ...baseReport }],
  reviews,
  drivers: [
    { _id: "dOld", championshipId: "s1" },
    { _id: "dNew", championshipId: "s1" },
  ],
  events: [{ _id: "e1", seriesId: "s1" }],
});

describe("review provenance after a reported-driver change", () => {
  it("counts a previous-driver review toward reviewed on create", async () => {
    const { ctx, byId } = makeDb(
      seedBase([
        {
          _id: "revStale",
          reportId: "rep1",
          userId: "stewardA",
          atFaultDriverId: "dOld",
          assessedReportedDriverId: "dOld",
        },
      ]),
    );

    const result = await createHandler(ctx, {
      userId: "stewardB",
      reportId: "rep1",
      incidentDescription: "desc",
      reviewNotes: "notes",
      recommendedPenalty: "pen1",
      atFaultDriverId: "dNew",
    });

    if (!result.success) throw new Error(result.error);
    expect(byId.get("rep1").status).toBe("reviewed");
    expect(byId.get(result.data).assessedReportedDriverId).toBe("dNew");
  });

  it("marks reviewed when two reviews assess the current driver", async () => {
    const { ctx, byId } = makeDb(
      seedBase([
        {
          _id: "revFresh",
          reportId: "rep1",
          userId: "stewardA",
          atFaultDriverId: "dNew",
          assessedReportedDriverId: "dNew",
        },
      ]),
    );

    const result = await createHandler(ctx, {
      userId: "stewardB",
      reportId: "rep1",
      incidentDescription: "desc",
      reviewNotes: "notes",
      recommendedPenalty: "pen1",
      atFaultDriverId: "dNew",
    });

    expect(result.success).toBe(true);
    expect(byId.get("rep1").status).toBe("reviewed");
  });

  it("stamps resubmitted reviews with the current driver via update", async () => {
    const { ctx, byId } = makeDb(
      seedBase([
        {
          _id: "revA",
          reportId: "rep1",
          userId: "stewardA",
          atFaultDriverId: "dOld",
          assessedReportedDriverId: "dOld",
        },
        {
          _id: "revB",
          reportId: "rep1",
          userId: "stewardB",
          atFaultDriverId: "dOld",
          assessedReportedDriverId: "dOld",
        },
      ]),
    );

    await updateHandler(ctx, {
      reviewId: "revA",
      userId: "stewardA",
      atFaultDriverId: "dNew",
    });
    expect(byId.get("revA").assessedReportedDriverId).toBe("dNew");
    expect(byId.get("rep1").status).toBe("reviewed");

    await updateHandler(ctx, {
      reviewId: "revB",
      userId: "stewardB",
      atFaultDriverId: "dNew",
    });
    expect(byId.get("revB").assessedReportedDriverId).toBe("dNew");
  });

  it("does not refresh provenance on metadata-only updates", async () => {
    const { ctx, byId } = makeDb(
      seedBase([
        {
          _id: "revA",
          reportId: "rep1",
          userId: "stewardA",
          atFaultDriverId: "dOld",
          assessedReportedDriverId: "dOld",
          reviewDate: 100,
        },
        {
          _id: "revB",
          reportId: "rep1",
          userId: "stewardB",
          atFaultDriverId: "dOld",
          assessedReportedDriverId: "dOld",
          reviewDate: 100,
        },
      ]),
    );

    for (const reviewId of ["revA", "revB"]) {
      await updateHandler(ctx, {
        reviewId,
        userId: "headSteward",
        candidateForStandardization: true,
        isAdjusted: false,
      });
    }

    expect(byId.get("revA").assessedReportedDriverId).toBe("dOld");
    expect(byId.get("revB").assessedReportedDriverId).toBe("dOld");
    expect(byId.get("revA").reviewDate).toBe(100);
  });

  it("copies the joint assessment to a linked second review on resubmission", async () => {
    const { ctx, byId } = makeDb(
      seedBase([
        {
          _id: "revA",
          reportId: "rep1",
          userId: "stewardA",
          atFaultDriverId: "dOld",
          assessedReportedDriverId: "dOld",
          linkedReviewId: "revB",
          reviewDate: 100,
        },
        {
          _id: "revB",
          reportId: "rep1",
          userId: "stewardB",
          atFaultDriverId: "dOld",
          assessedReportedDriverId: "dOld",
          linkedReviewId: "revA",
          reviewDate: 100,
        },
      ]),
    );

    await updateSecondHandler(ctx, {
      reviewId: "revA",
      userId: "stewardA",
      secondStewardId: "stewardB",
      incidentDescription: "reassessed",
      atFaultDriverId: "dNew",
    });

    expect(byId.get("revB").atFaultDriverId).toBe("dNew");
    expect(byId.get("revB").assessedReportedDriverId).toBe("dNew");
    expect(byId.get("revB").reviewDate).toBeGreaterThan(100);
    expect(byId.get("rep1").status).toBe("reviewed");
  });

});

describe("second steward validation and relinking", () => {
  const primary = { _id: "a", userId: "stewardA", reportId: "rep1" };
  const assessment = { incidentDescription: "joint", reviewNotes: "notes", recommendedPenalty: "pen1" };

  for (const [secondStewardId, message] of [
    ["stewardA", "different reviewer"],
    ["missing", "not found"],
    ["driverUser", "reviewer role"],
    ["eventManager", "reviewer role"],
    ["reporter", "reporting user"],
    ["stewardB", "reported driver"],
  ]) {
    it(`rejects ${secondStewardId} before creating or modifying reviews`, async () => {
      const { ctx, tables, byId } = makeDb(seedBase([]));
      byId.get("dNew").userId = "stewardB";
      const created = await createHandler(ctx, {
        ...assessment, userId: primary.userId, reportId: primary.reportId, secondStewardId,
      });
      expect(created).toMatchObject({ success: false, error: expect.stringContaining(message) });
      expect(tables["reviews"]).toHaveLength(0);
      expect(byId.get("rep1").status).toBe("pending");

      const reviewId = await ctx.db.insert("reviews", { userId: primary.userId, reportId: "rep1" });
      const updated = await updateSecondHandler(ctx, {
        ...assessment, userId: "headSteward", reviewId, secondStewardId,
      });
      expect(updated).toMatchObject({ success: false, error: expect.stringContaining(message) });
      expect(tables["reviews"]).toEqual([{ ...primary, _id: reviewId }]);
      expect(tables["changeHistory"]).toHaveLength(0);
    });
  }

  for (const secondStewardId of ["stewardB", "head", "manager"]) {
    it(`accepts eligible reviewer ${secondStewardId}`, async () => {
      const { ctx, tables, byId } = makeDb(seedBase([]));
      const result = await createHandler(ctx, {
        ...assessment, userId: primary.userId, reportId: primary.reportId, secondStewardId,
      });
      if (!result.success) throw new Error(result.error);
      expect(tables["reviews"]).toHaveLength(2);
      expect(byId.get(byId.get(result.data).linkedReviewId)).toMatchObject({
        userId: secondStewardId, linkedReviewId: result.data,
      });
      expect(byId.get("rep1").status).toBe("reviewed");
    });
  }

  for (const paired of [false, true]) {
    it(`requires elevated access to adopt a ${paired ? "paired" : "solo"} assessment`, async () => {
      const { ctx, tables, byId } = makeDb(seedBase([
        { ...primary },
        { _id: "b", reportId: "rep1", userId: "stewardB", reviewNotes: "original",
          linkedReviewId: paired ? "c" : undefined },
        ...(paired ? [{ _id: "c", reportId: "rep1", userId: "head", linkedReviewId: "b" }] : []),
      ]));
      const before = structuredClone(tables);
      const args = { ...assessment, reviewId: "a", secondStewardId: "stewardB" };
      await expect(updateSecondHandler(ctx, { ...args, userId: primary.userId })).rejects.toThrow("Unauthorized");
      expect(tables).toEqual(before);

      await updateSecondHandler(ctx, { ...args, userId: "headSteward" });
      expect(byId.get("a").linkedReviewId).toBe("b");
      expect(byId.get("b")).toMatchObject({ ...assessment, linkedReviewId: "a" });
      if (paired) expect(byId.get("c").linkedReviewId).toBeUndefined();
    });
  }

  for (const owner of ["stewardA", "stewardB"]) {
    it(`rejects a third-party at-fault driver owned by ${owner} on create and both updates`, async () => {
      const { ctx, tables, byId } = makeDb(seedBase([]));
      byId.get("dOld").userId = owner;
      const joint = { ...assessment, secondStewardId: "stewardB" };
      const conflict = { success: false, error: expect.stringContaining("at-fault driver") };
      expect(await createHandler(ctx, {
        ...joint, reportId: "rep1", userId: primary.userId, atFaultDriverId: "dOld",
      })).toMatchObject(conflict);
      expect(tables["reviews"]).toHaveLength(0);

      const reviewId = await ctx.db.insert("reviews", {
        reportId: "rep1", userId: primary.userId, atFaultDriverId: "dOld",
      });
      const args = { reviewId, userId: "headSteward" };
      const before = structuredClone(tables);
      expect(await updateSecondHandler(ctx, { ...joint, ...args })).toMatchObject(conflict);
      expect(tables).toEqual(before);

      const linkedReviewId = await ctx.db.insert("reviews", {
        reportId: "rep1", userId: "stewardB", linkedReviewId: reviewId,
      });
      await ctx.db.patch(reviewId, { linkedReviewId });
      const linkedBefore = structuredClone(tables);
      expect(await updateHandler(ctx, { ...args, atFaultDriverId: "dOld" })).toMatchObject(conflict);
      expect(tables).toEqual(linkedBefore);
    });
  }

  it("requires elevated access to reassign a linked assessment to a new reviewer", async () => {
    const { ctx, tables, byId } = makeDb(seedBase([
      { ...primary, linkedReviewId: "b" },
      { _id: "b", userId: "stewardB", reportId: "rep1", linkedReviewId: "a", reviewNotes: "original" },
    ]));
    const before = structuredClone(tables);
    const args = { ...assessment, reviewId: "a", secondStewardId: "stewardC" };
    await expect(updateSecondHandler(ctx, { ...args, userId: primary.userId })).rejects.toThrow("Unauthorized");
    expect(tables).toEqual(before);
    await updateSecondHandler(ctx, { ...args, userId: "headSteward" });
    expect(byId.get("b")).toMatchObject({ ...assessment, userId: "stewardC", linkedReviewId: "a" });
  });

  it("keeps an existing no-fault assessment clear on partial single and joint updates", async () => {
    const { ctx, byId } = makeDb(seedBase([
      { ...primary, linkedReviewId: "b", isNoDriverAtFault: true },
      { _id: "b", userId: "stewardB", reportId: "rep1", linkedReviewId: "a", isNoDriverAtFault: true },
    ]));
    const args = { userId: primary.userId, reviewId: "a", atFaultDriverId: "missing" };
    expect(await updateHandler(ctx, args)).toBe("a");
    expect(byId.get("a").atFaultDriverId).toBeUndefined();
    expect(await updateSecondHandler(ctx, { ...args, secondStewardId: "stewardB" })).toBe("a");
    for (const id of ["a", "b"]) {
      expect(byId.get(id).isNoDriverAtFault).toBeTrue();
      expect(byId.get(id).atFaultDriverId).toBeUndefined();
    }
  });

  for (const noFaultId of ["a", "b"]) {
    it(`respects review ${noFaultId}'s no-fault flag independently of its partner`, async () => {
      const { ctx, byId } = makeDb(seedBase([
        { ...primary, linkedReviewId: "b", isNoDriverAtFault: noFaultId === "a" },
        { _id: "b", userId: "stewardB", reportId: "rep1", linkedReviewId: "a", isNoDriverAtFault: noFaultId === "b" },
      ]));
      await updateSecondHandler(ctx, {
        userId: primary.userId, reviewId: "a", secondStewardId: "stewardB", atFaultDriverId: "dOld",
      });
      expect(byId.get(noFaultId).atFaultDriverId).toBeUndefined();
      expect(byId.get(noFaultId === "a" ? "b" : "a").atFaultDriverId).toBe("dOld");
    });
  }

  it("checks a partner's retained driver before reassigning a joint review", async () => {
    const { ctx, tables, byId } = makeDb(seedBase([
      { ...primary, linkedReviewId: "b" },
      { _id: "b", userId: "head", reportId: "rep1", linkedReviewId: "a", atFaultDriverId: "dOld" },
    ]));
    byId.get("dOld").userId = "stewardB";
    const before = structuredClone(tables);
    const result = await updateSecondHandler(ctx, {
      ...assessment, userId: "headSteward", reviewId: "a", secondStewardId: "stewardB",
    });
    expect(result).toMatchObject({ success: false, error: expect.stringContaining("at-fault driver") });
    expect(tables).toEqual(before);
  });

  it("ignores an at-fault driver when no driver is at fault", async () => {
    const { ctx, tables, byId } = makeDb(seedBase([]));
    byId.get("dOld").userId = primary.userId;
    const args = { ...assessment, userId: primary.userId, atFaultDriverId: "dOld", isNoDriverAtFault: true };
    const result = await createHandler(ctx, { ...args, reportId: "rep1" });
    if (!result.success) throw new Error(result.error);
    const reviewId = result.data;
    expect(byId.get(reviewId).atFaultDriverId).toBeUndefined();
    expect(await updateHandler(ctx, { ...args, reviewId })).toBe(reviewId);
    await updateSecondHandler(ctx, { ...args, reviewId, secondStewardId: "stewardB" });
    expect(tables["reviews"]).toHaveLength(2);
    for (const review of tables["reviews"]) {
      expect(review.isNoDriverAtFault).toBeTrue();
      expect(review.atFaultDriverId).toBeUndefined();
    }
  });

  for (const linked of [false, true]) {
    it(`relinks a previously ${linked ? "paired" : "solo"} review without orphaning either partner`, async () => {
      const { ctx, tables, byId } = makeDb(seedBase([
        { ...primary, linkedReviewId: linked ? "b" : undefined },
        ...(linked ? [{ _id: "b", userId: "stewardB", reportId: "rep1", linkedReviewId: "a" }] : []),
        { _id: "c", userId: "head", reportId: "rep1", linkedReviewId: "d" },
        { _id: "d", userId: "manager", reportId: "rep1", linkedReviewId: "c" },
      ]));
      await updateSecondHandler(ctx, {
        ...assessment, reviewId: "a", userId: "headSteward", secondStewardId: "head",
      });
      expect(byId.get("a").linkedReviewId).toBe("c");
      expect(byId.get("c")).toMatchObject({ linkedReviewId: "a", ...assessment });
      expect(byId.get("d").linkedReviewId).toBeUndefined();
      if (linked) {
        expect(byId.get("b").linkedReviewId).toBeUndefined();
        expect(byId.get("b").userId).toBe("stewardB");
      }
      expect(tables["reviews"]).toHaveLength(linked ? 4 : 3);
    });
  }
});

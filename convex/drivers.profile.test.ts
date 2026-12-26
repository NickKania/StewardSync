import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { getDriverStats, getUserProfile, getById } from "./drivers";
import { reportCounter } from "./reportCounter";
import { stageScenario } from "./testMode";
import { asActor } from "../tests/session";

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type Predicate = (row: Row) => boolean;

function createInMemoryDb() {
  let nextId = 0;
  let reportNumber = 0;
  const rows = new Map<string, Row>();
  const tableOf = (id: string) => id.split(":")[0];

  const get = async (id: string) => rows.get(id) ?? null;
  const insert = async (table: string, data: Record<string, unknown>) => {
    const _creationTime = ++nextId;
    const _id = `${table}:${nextId}`;
    rows.set(_id, { ...data, _id, _creationTime });
    return _id;
  };
  const patch = async (id: string, changes: Record<string, unknown>) => {
    Object.assign(rows.get(id)!, changes);
  };
  const remove = async (id: string) => {
    rows.delete(id);
  };

  const query = (table: string) => {
    const predicates: Predicate[] = [];
    let direction = "asc";
    const current = () => {
      const matching = Array.from(rows.values()).filter(
        (row) =>
          tableOf(row._id) === table &&
          predicates.every((predicate) => predicate(row)),
      );
      return direction === "desc" ? matching.reverse() : matching;
    };
    const selection = {
      withIndex(_index: string, configure: (index: unknown) => void) {
        const index = {
          eq(field: string, value: unknown) {
            predicates.push((row) => row[field] === value);
            return index;
          },
        };
        configure(index);
        return selection;
      },
      filter(configure: (filter: unknown) => Predicate) {
        predicates.push(
          configure({
            field: (key: string) => (row: Row) => row[key],
            eq:
              (field: (row: Row) => unknown, value: unknown) => (row: Row) =>
                field(row) === value,
            lte:
              (field: (row: Row) => number, value: number) => (row: Row) =>
                field(row) <= value,
            or:
              (...options: Predicate[]) =>
              (row: Row) =>
                options.some((predicate) => predicate(row)),
          }),
        );
        return selection;
      },
      order(sort: string) {
        direction = sort;
        return selection;
      },
      collect: async () => current(),
      first: async () => current()[0] ?? null,
      unique: async () => {
        const matches = current();
        if (matches.length > 1) throw new Error("Expected unique index");
        return matches[0] ?? null;
      },
    };
    return selection;
  };

  const ctx = {
    db: {
      get,
      insert,
      patch,
      delete: remove,
      query,
      normalizeId: (table: string, id: string) =>
        tableOf(id) === table ? id : null,
      system: { get: (_table: string, id: string) => get(id) },
    },
    scheduler: { cancel: async () => {} },
  } as unknown as MutationCtx & QueryCtx;

  spyOn(reportCounter, "inc").mockImplementation(async () => {
    reportNumber++;
  });
  spyOn(reportCounter, "count").mockImplementation(async () => reportNumber);

  return {
    ctx,
    insert: insert as <Table extends TableNames>(
      table: Table,
      data: Omit<Doc<Table>, "_id" | "_creationTime">,
    ) => Promise<Id<Table>>,
  };
}

const originalTestMode = process.env["STEWARDSYNC_TEST_MODE"];
const originalCloudUrl = process.env["CONVEX_CLOUD_URL"];

describe("grouped driver profile report counts", () => {
  beforeEach(() => {
    process.env["STEWARDSYNC_TEST_MODE"] = "true";
    process.env["CONVEX_CLOUD_URL"] = "http://127.0.0.1:3210";
  });

  afterEach(() => {
    if (originalTestMode === undefined) {
      delete process.env["STEWARDSYNC_TEST_MODE"];
    } else {
      process.env["STEWARDSYNC_TEST_MODE"] = originalTestMode;
    }
    if (originalCloudUrl === undefined) {
      delete process.env["CONVEX_CLOUD_URL"];
    } else {
      process.env["CONVEX_CLOUD_URL"] = originalCloudUrl;
    }
    spyOn(reportCounter, "inc").mockRestore();
    spyOn(reportCounter, "count").mockRestore();
  });

  it("aggregates multi-series report counts once per user without double-counting", async () => {
    const state = createInMemoryDb();
    const now = Date.now();

    const driverRoleId = await state.insert("roles", {
      name: "driver",
      displayName: "Driver",
    });
    const multiSeriesUserId = await state.insert("users", {
      name: "Alex Multi",
      officialName: "A. Multi",
      roleId: driverRoleId,
      createdAt: now,
    });
    const rivalUserId = await state.insert("users", {
      name: "Rival Driver",
      officialName: "R. Driver",
      roleId: driverRoleId,
      createdAt: now,
    });

    const seriesA = await state.insert("series", {
      name: "GT3 Sprint",
      isActive: true,
      createdAt: now,
    });
    const seriesB = await state.insert("series", {
      name: "Endurance Cup",
      isActive: true,
      createdAt: now,
    });

    const eventA = await state.insert("events", {
      seriesId: seriesA,
      eventNumber: 1,
      trackName: "Spa",
      eventDate: now - 86_400_000,
      createdAt: now,
    });
    const raceA = await state.insert("races", {
      eventId: eventA,
      raceNumber: 1,
      createdAt: now,
    });
    const eventB = await state.insert("events", {
      seriesId: seriesB,
      eventNumber: 1,
      trackName: "Monza",
      eventDate: now,
      createdAt: now,
    });
    const raceB = await state.insert("races", {
      eventId: eventB,
      raceNumber: 1,
      createdAt: now,
    });

    const penaltyA = await state.insert("penalties", {
      seriesId: seriesA,
      name: "5s Penalty",
      timePenalty: 5,
      timePenaltyLap1: 5,
      licensePoints: 2,
      createdAt: now,
    });
    const penaltyB = await state.insert("penalties", {
      seriesId: seriesB,
      name: "10s Penalty",
      timePenalty: 10,
      timePenaltyLap1: 10,
      licensePoints: 3,
      createdAt: now,
    });

    const driverA = await state.insert("drivers", {
      championshipId: seriesA,
      driverNumber: 11,
      driverName: "Alex Multi",
      userId: multiSeriesUserId,
      accumulatedLicensePoints: 0,
      isActive: true,
      createdAt: now,
    });
    const driverB = await state.insert("drivers", {
      championshipId: seriesB,
      driverNumber: 77,
      driverName: "Alex Multi",
      userId: multiSeriesUserId,
      accumulatedLicensePoints: 0,
      isActive: true,
      createdAt: now,
    });
    const rivalA = await state.insert("drivers", {
      championshipId: seriesA,
      driverNumber: 22,
      driverName: "Rival Driver",
      userId: rivalUserId,
      accumulatedLicensePoints: 0,
      isActive: true,
      createdAt: now,
    });
    const rivalB = await state.insert("drivers", {
      championshipId: seriesB,
      driverNumber: 88,
      driverName: "Rival Driver",
      userId: rivalUserId,
      accumulatedLicensePoints: 0,
      isActive: true,
      createdAt: now,
    });

    // 3 reports filed by multiSeriesUserId across both series:
    // 1) Filed against rivalA (pending)
    await state.insert("reports", {
      reportDate: now,
      reportingUserId: multiSeriesUserId,
      reportingDriverId: driverA,
      reportedDriverId: rivalA,
      eventId: eventA,
      raceId: raceA,
      lap: "1",
      turn: "1",
      description: "Filed in Series A against rival.",
      status: "pending",
      isFinalized: false,
      createdAt: now,
      updatedAt: now,
    });
    // 2) Filed against rivalB (finalized)
    await state.insert("reports", {
      reportDate: now,
      reportingUserId: multiSeriesUserId,
      reportingDriverId: driverB,
      reportedDriverId: rivalB,
      atFaultDriverId: rivalB,
      appliedPenalty: penaltyB,
      eventId: eventB,
      raceId: raceB,
      lap: "2",
      turn: "4",
      description: "Filed in Series B against rival.",
      status: "finalized",
      isFinalized: true,
      finalizedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    // 3) Self-report in Series A (counts once in filed AND once in against/finalized)
    await state.insert("reports", {
      reportDate: now,
      reportingUserId: multiSeriesUserId,
      reportingDriverId: driverA,
      reportedDriverId: driverA,
      atFaultDriverId: driverA,
      appliedPenalty: penaltyA,
      isSelfReport: true,
      eventId: eventA,
      raceId: raceA,
      lap: "3",
      turn: "2",
      description: "Self-report in Series A.",
      status: "finalized",
      isFinalized: true,
      finalizedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    // Reports filed by rival against multiSeriesUserId:
    // 4) Pending report against driverA (no atFaultDriverId yet)
    await state.insert("reports", {
      reportDate: now,
      reportingUserId: rivalUserId,
      reportingDriverId: rivalA,
      reportedDriverId: driverA,
      eventId: eventA,
      raceId: raceA,
      lap: "4",
      turn: "5",
      description: "Pending report against driverA.",
      status: "pending",
      isFinalized: false,
      createdAt: now,
      updatedAt: now,
    });
    // 5) Reviewed report against driverB (counts in against, not pending/finalized)
    await state.insert("reports", {
      reportDate: now,
      reportingUserId: rivalUserId,
      reportingDriverId: rivalB,
      reportedDriverId: driverB,
      eventId: eventB,
      raceId: raceB,
      lap: "5",
      turn: "6",
      description: "Reviewed report against driverB.",
      status: "reviewed",
      isFinalized: false,
      createdAt: now,
      updatedAt: now,
    });
    // 6) Finalized report against driverB with atFaultDriverId === driverB
    await state.insert("reports", {
      reportDate: now,
      reportingUserId: rivalUserId,
      reportingDriverId: rivalB,
      reportedDriverId: driverB,
      atFaultDriverId: driverB,
      appliedPenalty: penaltyB,
      eventId: eventB,
      raceId: raceB,
      lap: "6",
      turn: "7",
      description: "Finalized report against driverB.",
      status: "finalized",
      isFinalized: true,
      finalizedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    // 7) Report initially against driverA but reassigned at-fault to rivalA (must NOT count against driverA)
    await state.insert("reports", {
      reportDate: now,
      reportingUserId: rivalUserId,
      reportingDriverId: rivalA,
      reportedDriverId: driverA,
      atFaultDriverId: rivalA,
      appliedPenalty: penaltyA,
      eventId: eventA,
      raceId: raceA,
      lap: "7",
      turn: "8",
      description: "Reassigned fault away from driverA.",
      status: "finalized",
      isFinalized: true,
      finalizedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    // 8) Report initially against driverA, reassigned at-fault to driverB (both linked to same user -> count ONCE)
    await state.insert("reports", {
      reportDate: now,
      reportingUserId: rivalUserId,
      reportingDriverId: rivalB,
      reportedDriverId: driverA,
      atFaultDriverId: driverB,
      appliedPenalty: penaltyB,
      eventId: eventB,
      raceId: raceB,
      lap: "8",
      turn: "9",
      description: "Reassigned fault between linked profiles of the same user.",
      status: "finalized",
      isFinalized: true,
      finalizedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const [groupedProfile, statsA, statsB] = await Promise.all([
      asActor(getUserProfile, multiSeriesUserId, "driver")._handler(state.ctx, { userId: multiSeriesUserId }),
      asActor(getDriverStats, multiSeriesUserId, "driver")._handler(state.ctx, { driverId: driverA }),
      asActor(getDriverStats, multiSeriesUserId, "driver")._handler(state.ctx, { driverId: driverB }),
    ]);

    expect(groupedProfile).not.toBeNull();
    expect(groupedProfile!.profiles).toHaveLength(2);

    // Filed reports counted ONCE per user (3), not 3 * 2 = 6.
    // Against driverA: #3 (finalized) + #4 (pending) = 2 (1 pending, 1 finalized)
    // Against driverB: #5 (reviewed) + #6 (finalized) + #8 (finalized) = 3 (0 pending, 2 finalized)
    // Combined grouped totals: 3 filed, 5 against, 1 pending, 3 finalized.
    expect(groupedProfile!.stats).toEqual({
      reportsFiledCount: 3,
      reportsAgainstCount: 5,
      pendingReports: 1,
      finalizedReports: 3,
    });

    // Standalone driver stats agree with per-profile stats and share the single user-level filed count.
    expect(statsA).toMatchObject({
      reportsFiledCount: 3,
      reportsAgainstCount: 2,
      pendingReports: 1,
      finalizedReports: 1,
    });
    expect(statsB).toMatchObject({
      reportsFiledCount: 3,
      reportsAgainstCount: 3,
      pendingReports: 0,
      finalizedReports: 2,
    });

    const profileA = groupedProfile!.profiles.find(
      (profile) => profile.driverId === driverA,
    );
    const profileB = groupedProfile!.profiles.find(
      (profile) => profile.driverId === driverB,
    );
    expect(profileA).toMatchObject({
      reportsAgainstCount: statsA!.reportsAgainstCount,
      pendingReports: statsA!.pendingReports,
      finalizedReports: statsA!.finalizedReports,
    });
    expect(profileB).toMatchObject({
      reportsAgainstCount: statsB!.reportsAgainstCount,
      pendingReports: statsB!.pendingReports,
      finalizedReports: statsB!.finalizedReports,
    });
    expect("reportsFiledCount" in profileA!).toBe(false);
    expect("reportsFiledCount" in profileB!).toBe(false);
  });

  it("counts filed reports for a user with no linked driver profiles", async () => {
    const state = createInMemoryDb();
    const now = Date.now();
    const roleId = await state.insert("roles", {
      name: "driver",
      displayName: "Driver",
    });
    const unlinkedUserId = await state.insert("users", {
      name: "Unlinked Reporter",
      roleId,
      createdAt: now,
    });
    const seriesId = await state.insert("series", {
      name: "GT3",
      isActive: true,
      createdAt: now,
    });
    const eventId = await state.insert("events", {
      seriesId,
      eventNumber: 1,
      trackName: "Spa",
      eventDate: now,
      createdAt: now,
    });
    const raceId = await state.insert("races", {
      eventId,
      raceNumber: 1,
      createdAt: now,
    });
    const targetDriverId = await state.insert("drivers", {
      championshipId: seriesId,
      driverNumber: 99,
      driverName: "Target Driver",
      createdAt: now,
    });
    await state.insert("reports", {
      reportDate: now,
      reportingUserId: unlinkedUserId,
      reportedDriverId: targetDriverId,
      eventId,
      raceId,
      lap: "1",
      turn: "1",
      description: "Filed before driver profile link existed.",
      status: "pending",
      isFinalized: false,
      createdAt: now,
      updatedAt: now,
    });

    const groupedProfile = await asActor(getUserProfile, unlinkedUserId, "driver")._handler(state.ctx, {
      userId: unlinkedUserId,
    });
    expect(groupedProfile!.profiles).toHaveLength(0);
    expect(groupedProfile!.stats).toEqual({
      reportsFiledCount: 1,
      reportsAgainstCount: 0,
      pendingReports: 0,
      finalizedReports: 0,
    });
  });

  it("matches grouped and standalone counts across staged review_workflow and race_ban_review fixtures", async () => {
    const state = createInMemoryDb();
    const review = await stageScenario._handler(state.ctx, {
      scenario: "review_workflow",
      scenarioId: "profile-check-review",
      resetScenario: false,
    });
    const raceBan = await stageScenario._handler(state.ctx, {
      scenario: "race_ban_review",
      scenarioId: "profile-check-race-ban",
      resetScenario: false,
    });

    const driver1UserId = review.users.driver.id;
    const driver2UserId = review.users.driver_2.id;

    const [
      driver1Grouped,
      driver1ReviewStats,
      driver1RaceBanStats,
      driver2Grouped,
      driver2ReviewStats,
      driver2RaceBanStats,
    ] = await Promise.all([
      asActor(getUserProfile, driver1UserId, "driver")._handler(state.ctx, { userId: driver1UserId }),
      asActor(getDriverStats, driver1UserId, "driver")._handler(state.ctx, {
        driverId: review.driverIds.driver1,
      }),
      asActor(getDriverStats, driver1UserId, "driver")._handler(state.ctx, {
        driverId: raceBan.driverIds.driver1,
      }),
      asActor(getUserProfile, driver2UserId, "driver")._handler(state.ctx, { userId: driver2UserId }),
      asActor(getDriverStats, driver2UserId, "driver")._handler(state.ctx, {
        driverId: review.driverIds.driver2,
      }),
      asActor(getDriverStats, driver2UserId, "driver")._handler(state.ctx, {
        driverId: raceBan.driverIds.driver2,
      }),
    ]);

    // driver (user 1): filed 5 in review_workflow + 2 in race_ban_review = 7 total (counted once per user).
    // Against driver1: 0 in review_workflow + 2 finalized in race_ban_review = 2 against, 0 pending, 2 finalized.
    expect(driver1Grouped!.profiles).toHaveLength(2);
    expect(driver1Grouped!.stats).toEqual({
      reportsFiledCount: 7,
      reportsAgainstCount: 2,
      pendingReports: 0,
      finalizedReports: 2,
    });
    expect(driver1ReviewStats).toMatchObject({
      reportsFiledCount: 7,
      reportsAgainstCount: 0,
      pendingReports: 0,
      finalizedReports: 0,
    });
    expect(driver1RaceBanStats).toMatchObject({
      reportsFiledCount: 7,
      reportsAgainstCount: 2,
      pendingReports: 0,
      finalizedReports: 2,
    });

    // driver_2 (user 2): filed 0 in review_workflow + 2 in race_ban_review = 2 total (counted once per user).
    // Against driver2: 5 in review_workflow (2 pending, 1 reviewed, 1 finalized, 1 rejected)
    //                + 2 in race_ban_review (2 finalized) = 7 against, 2 pending, 3 finalized.
    expect(driver2Grouped!.profiles).toHaveLength(2);
    expect(driver2Grouped!.stats).toEqual({
      reportsFiledCount: 2,
      reportsAgainstCount: 7,
      pendingReports: 2,
      finalizedReports: 3,
    });
    expect(driver2ReviewStats).toMatchObject({
      reportsFiledCount: 2,
      reportsAgainstCount: 5,
      pendingReports: 2,
      finalizedReports: 1,
    });
    expect(driver2RaceBanStats).toMatchObject({
      reportsFiledCount: 2,
      reportsAgainstCount: 2,
      pendingReports: 0,
      finalizedReports: 2,
    });
  });

  it("rejects cross-account profile and stats reads", async () => {
    const state = createInMemoryDb();
    const now = Date.now();
    const role = await state.insert("roles", { name: "driver", displayName: "Driver" });
    const owner = await state.insert("users", { name: "Owner", roleId: role, createdAt: now });
    const other = await state.insert("users", { name: "Other", roleId: role, createdAt: now });
    const driver = await state.insert("drivers", {
      driverName: "Owner Driver", userId: owner, steamId: "private-steam", note: "private note", createdAt: now,
    });

    await expect(asActor(getUserProfile, other, "driver")._handler(state.ctx, { userId: owner })).rejects.toThrow("Unauthorized");
    await expect(asActor(getDriverStats, other, "driver")._handler(state.ctx, { driverId: driver })).rejects.toThrow("Unauthorized");
    const publicView = await asActor(getById, owner, "driver")._handler(state.ctx, { driverId: driver });
    expect(publicView).not.toHaveProperty("steamId");
    expect(publicView).not.toHaveProperty("note");
  });
});

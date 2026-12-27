import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { Doc } from "./_generated/dataModel";
import { createInMemoryDb, useTestMode } from "../tests/inMemoryDb";
import { getDriverStats, getUserProfile, getById, getPenaltyHistory, updateUserAssociation } from "./drivers";
import { stageScenario } from "./testMode";
import { asActor, testHandler } from "../tests/session";

describe("grouped driver profile report counts", () => {
  useTestMode(beforeEach, afterEach);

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

    type ReportFixture = Pick<Doc<"reports">,
      | "reportingUserId" | "reportingDriverId" | "reportedDriverId"
      | "eventId" | "raceId" | "status" | "atFaultDriverId"
      | "appliedPenalty" | "isSelfReport" | "description"
    >;
    const insertReport = (report: ReportFixture) =>
      state.insert("reports", {
        ...report,
        reportDate: now,
        lap: "1",
        turn: "1",
        isFinalized: report.status === "finalized",
        ...(report.status === "finalized" ? { finalizedAt: now } : {}),
        createdAt: now,
        updatedAt: now,
      });

    const alexA = { reportingUserId: multiSeriesUserId, reportingDriverId: driverA, eventId: eventA, raceId: raceA };
    const alexB = { reportingUserId: multiSeriesUserId, reportingDriverId: driverB, eventId: eventB, raceId: raceB };
    const opponentA = { reportingUserId: rivalUserId, reportingDriverId: rivalA, eventId: eventA, raceId: raceA };
    const opponentB = { reportingUserId: rivalUserId, reportingDriverId: rivalB, eventId: eventB, raceId: raceB };

    await insertReport({
      ...alexA, reportedDriverId: rivalA, status: "pending",
      description: "Filed in Series A against rival.",
    });
    await insertReport({
      ...alexB, reportedDriverId: rivalB, status: "finalized",
      atFaultDriverId: rivalB, appliedPenalty: penaltyB,
      description: "Filed in Series B against rival.",
    });
    await insertReport({
      ...alexA, reportedDriverId: driverA, status: "finalized",
      atFaultDriverId: driverA, appliedPenalty: penaltyA, isSelfReport: true,
      description: "Self-report in Series A.",
    });
    await insertReport({
      ...opponentA, reportedDriverId: driverA, status: "pending",
      description: "Pending report against driverA.",
    });
    await insertReport({
      ...opponentB, reportedDriverId: driverB, status: "reviewed",
      description: "Reviewed report against driverB.",
    });
    await insertReport({
      ...opponentB, reportedDriverId: driverB, status: "finalized",
      atFaultDriverId: driverB, appliedPenalty: penaltyB,
      description: "Finalized report against driverB.",
    });
    await insertReport({
      ...opponentA, reportedDriverId: driverA, status: "finalized",
      atFaultDriverId: rivalA, appliedPenalty: penaltyA,
      description: "Reassigned fault away from driverA.",
    });
    await insertReport({
      ...opponentB, reportedDriverId: driverA, status: "finalized",
      atFaultDriverId: driverB, appliedPenalty: penaltyB,
      description: "Reassigned fault between linked profiles of the same user.",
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
    const review = await testHandler(stageScenario)(state.ctx, {
      scenario: "review_workflow",
      scenarioId: "profile-check-review",
      resetScenario: false,
    });
    const raceBan = await testHandler(stageScenario)(state.ctx, {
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

  it("ignores historical text and foreign IDs in both penalty histories", async () => {
    const state = createInMemoryDb();
    const fixture = await testHandler(stageScenario)(state.ctx, {
      scenario: "review_workflow", scenarioId: "invalid-penalties", resetScenario: false,
    });
    const userId = fixture.users.driver_2.id;
    const driverId = fixture.driverIds.driver2;
    const reads = spyOn(state.rows, "get");
    for (const appliedPenalty of ["legacy penalty", fixture.seriesId]) {
      await state.patch(fixture.reports["finalizedReport"].id, { appliedPenalty });
      const history = await asActor(getPenaltyHistory, userId, "driver")._handler(state.ctx, { driverId });
      const profile = await asActor(getUserProfile, userId, "driver")._handler(state.ctx, { userId });
      const expected = [{ penaltyName: null, licensePoints: 0 }];
      expect(reads).not.toHaveBeenCalledWith("legacy penalty");
      expect(history).toMatchObject(expected);
      expect(profile!.profiles[0].penalties).toMatchObject(expected);
    }
  });
});

describe("Steam moderation during driver reassignment", () => {
  for (const moderation of [
    { isBanned: true, note: "Suspended" },
    { isBanned: true },
    { isBanned: false, note: "Warning" },
  ]) {
    it(`blocks unlink and preserves ${JSON.stringify(moderation)} on relink`, async () => {
      const state = createInMemoryDb();
      const createdAt = Date.now();
      const roleId = await state.insert("roles", { name: "league_manager", displayName: "Manager" });
      const userId = await state.insert("users", { name: "Manager", roleId, createdAt });
      const newUserId = await state.insert("users", { name: "New owner", roleId, createdAt });
      const steamId = "steam-1";
      const driverId = await state.insert("drivers", { driverName: "Driver", steamId, userId, createdAt });
      const mappingId = await state.insert("steamUserMappings", { steamId, userId, createdAt, ...moderation });
      const associate = asActor(updateUserAssociation, userId)._handler;

      await expect(associate(state.ctx, { userId, driverId })).rejects.toThrow("Cannot unlink");
      expect(await state.get(driverId)).toMatchObject({ userId });
      expect(await state.get(mappingId)).toMatchObject({ userId, ...moderation });

      await associate(state.ctx, { userId, driverId, newUserId });
      expect(await state.get(driverId)).toMatchObject({ userId: newUserId });
      expect(await state.get(mappingId)).toMatchObject({ userId: newUserId, ...moderation });
    });
  }
});

import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { createInMemoryDb, useTestMode } from "../tests/inMemoryDb";
import { testHandler } from "../tests/session";
import { assignPenaltiesForSeries } from "./migrations";
import { stageScenario } from "./testMode";

useTestMode(beforeEach, afterEach);

it("counts only valid at-fault points and assigns the strongest eligible threshold once", async () => {
  const state = createInMemoryDb();
  const fixture = await testHandler(stageScenario)(state.ctx, {
    scenario: "review_workflow", scenarioId: "migration", resetScenario: false,
  });
  const { seriesId, seriesPenaltyIds, driverClassIds, reports, penaltyIds } = fixture;
  const assign = () => testHandler(assignPenaltiesForSeries)(state.ctx, { seriesId });
  const threshold = (points: number) => state.insert("seriesPenaltyThresholds", {
    seriesPenaltyId: seriesPenaltyIds.qualifyingBan, threshold: points,
    driverClassIds: [driverClassIds.pro], requiresReview: points === 2, createdAt: 1,
  });
  await threshold(1);
  const strongest = await threshold(2);
  const reportId = reports["finalizedReport"].id;
  await state.patch(reportId, { isNoDriverAtFault: true, atFaultDriverId: undefined });
  expect((await assign()).assignedCount).toBe(0);
  const reads = spyOn(state.rows, "get");
  for (const appliedPenalty of ["historical", seriesId]) {
    await state.patch(reportId, { isNoDriverAtFault: false, appliedPenalty });
    expect((await assign()).assignedCount).toBe(0);
    expect(reads).not.toHaveBeenCalledWith(appliedPenalty);
  }
  await state.patch(reportId, { appliedPenalty: penaltyIds.fiveSec });
  expect(await assign()).toMatchObject({ assignedCount: 1, assignedPenalties: [{ threshold: 2 }] });
  expect(await assign()).toMatchObject({ assignedCount: 0, existingCount: 1 });
  expect(await state.ctx.db.query("driverSeriesPenalties").collect()).toMatchObject([
    { seriesPenaltyThresholdId: strongest, requiresReview: true, pointsAtAssignment: 2 },
  ]);

  const assignment = (await state.ctx.db.query("driverSeriesPenalties").collect())[0];
  const upgraded = await threshold(3);
  await state.patch(reportId, { appliedPenalty: penaltyIds.tenSec });
  expect(await assign()).toMatchObject({ assignedCount: 0, existingCount: 1 });
  expect(await state.get(assignment._id)).toMatchObject({
    seriesPenaltyThresholdId: upgraded, requiresReview: false, pointsAtAssignment: 3,
  });
});

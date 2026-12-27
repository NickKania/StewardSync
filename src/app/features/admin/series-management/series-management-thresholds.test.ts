import "@angular/compiler";
import { Injector, runInInjectionContext } from "@angular/core";
import { expect, it, mock } from "bun:test";

import type { Id } from "@convex/_generated/dataModel";
import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { SeriesManagementComponent } from "./series-management.component";

it("keeps the threshold ID referenced by penalties and reviews while adding and removing rows", async () => {
  const mutation = mock(async () => undefined);
  const api = {
    driverClasses: { getDriverClassesWithUsage: "classes" },
    seriesPenalties: { update: "editPenalty" },
    seriesPenaltyThresholds: { update: "update", create: "create", remove: "remove" },
  };
  const injector = Injector.create({ providers: [
    { provide: ConvexService, useValue: { api, mutation, query: async () => [] } },
    { provide: AuthService, useValue: { requireUserId: () => "manager" } },
  ] });
  const page = runInInjectionContext(injector, () => new SeriesManagementComponent());
  const seriesPenaltyId = "rule" as Id<"seriesPenalties">;
  page.editSeriesPenalty({
    _id: seriesPenaltyId,
    seriesId: "series" as Id<"series">,
    penaltyName: "Ban",
    createdAt: 1,
    thresholds: ["referenced", "discarded"].map((id, index) => ({
      _id: id as Id<"seriesPenaltyThresholds">,
      seriesPenaltyId,
      threshold: index + 1,
      driverClassIds: ["a" as Id<"driverClasses">],
      createdAt: 1,
    })),
  });
  page.removeThreshold("discarded");
  page.thresholds[0].threshold = 3;
  page.onThresholdClassesChange("referenced", ["b"]);
  page.addThreshold();
  page.thresholds[1].threshold = 4;
  page.thresholds[1].selectedDriverClasses = ["a"];
  await page.saveSeriesPenalty();

  const common = { currentUserId: "manager", requiresReview: false };
  expect(mutation.mock.calls.slice(1)).toEqual([
    ["update", { ...common, id: "referenced", threshold: 3, driverClassIds: ["b"] }],
    ["create", { ...common, seriesPenaltyId, threshold: 4, driverClassIds: ["a"] }],
    ["remove", { currentUserId: "manager", id: "discarded" }],
  ]);
});

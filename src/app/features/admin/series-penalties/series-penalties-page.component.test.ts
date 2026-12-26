import "@angular/compiler";
import {
  createEnvironmentInjector,
  Injector,
  runInInjectionContext,
  signal,
  ɵEffectScheduler,
  ɵINJECTOR_SCOPE,
  type EnvironmentInjector,
} from "@angular/core";
import { ActivatedRoute, convertToParamMap, Router } from "@angular/router";
import { afterEach, describe, expect, it, mock } from "bun:test";
import { BehaviorSubject } from "rxjs";

import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { SidebarStateService } from "@core/services/sidebar-state.service";
import { ToastService } from "@core/services/toast.service";
import { StatisticsDashboardComponent } from "@features/statistics/statistics-dashboard/statistics-dashboard.component";
import { SeriesPenaltiesPageComponent } from "./series-penalties-page.component";

const series = { _id: "s1", name: "Winter", isActive: false };
const fields = {
  name: "Contact",
  timePenalty: 5,
  timePenaltyLap1: 10,
  licensePoints: 2,
  selfReportReduction: 3,
  selfReportLicensePointReduction: 1,
  allowNoDriverAtFault: true,
};
const incident = { _id: "incident", seriesId: series._id, ...fields };
const ruleFields = { penaltyName: "Warning", penaltyDescription: "Review" };
const threshold = { threshold: 5, requiresReview: true, driverClassIds: ["class"] };
const rule = {
  _id: "rule",
  seriesId: series._id,
  ...ruleFields,
  thresholds: [{ _id: "threshold", ...threshold }],
};
const legendItem = { penaltyName: "Warning", thresholds: [{ threshold: 5, classNames: ["Pro"] }] };
const currentUserId = "manager";
const api = {
  series: { getById: "series", listActive: "active" },
  events: { list: "events" },
  statistics: { getSeriesOverview: "overview" },
  driverClasses: { getDriverClassesWithUsage: "classes" },
  penalties: { getBySeries: "incidents", create: "createIncident", update: "updateIncident" },
  seriesPenalties: { listBySeries: "rules", create: "createRule", update: "updateRule" },
  seriesPenaltyThresholds: {
    create: "createThreshold",
    update: "updateThreshold",
    remove: "removeThreshold",
  },
};

const editorApi = { ...api, driverClasses: { ...api.driverClasses, listBySeries: "classOptions" } };

let injector: EnvironmentInjector;
afterEach(() => injector.destroy());

function setup(id = "s1") {
  const paramMap = new BehaviorSubject(convertToParamMap(id ? { seriesId: id } : {}));
  const queryParams = new BehaviorSubject({ series: id });
  const navigate = mock();
  const query = mock(async (name: string, args: { id?: string }): Promise<unknown> => {
    if (name === "classOptions") return [{ _id: "class", className: "Pro" }];
    if (name === "series") return args.id === "missing" ? null : { ...series, _id: args.id };
    if (name === "overview") return { points: [], legend: [legendItem] };
    if (name === "classes") return [{ _id: "class" }];
    return [];
  });
  const mutation = mock(async () => "rule");
  const unsubscribe = mock();
  const createReactiveQuery = mock((name: string) => ({
    data: signal(name === "rules" ? [rule] : [incident]),
    unsubscribe,
  }));
  injector = createEnvironmentInjector(
    [
      { provide: ɵINJECTOR_SCOPE, useValue: "root" },
      {
        provide: ActivatedRoute,
        useValue: { paramMap, queryParams, snapshot: { queryParams: queryParams.value } },
      },
      { provide: Router, useValue: { navigate } },
      { provide: SidebarStateService, useValue: { setExportMode: mock() } },
      { provide: ConvexService, useValue: { api: editorApi, query, mutation, createReactiveQuery } },
      { provide: AuthService, useValue: { getUserId: () => currentUserId } },
      { provide: ToastService, useValue: { success: mock(), error: mock() } },
    ],
    Injector.NULL as EnvironmentInjector,
  );
  return { paramMap, queryParams, navigate, query, mutation, createReactiveQuery, unsubscribe };
}

async function load(id?: string) {
  const services = setup(id);
  const page = runInInjectionContext(injector, () => new SeriesPenaltiesPageComponent());
  await Bun.sleep(0);
  return { page, ...services };
}

describe("SeriesPenaltiesPageComponent", () => {
  it("loads both penalty lists scoped to the route series", async () => {
    const { page, query, createReactiveQuery } = await load();
    expect(query).toHaveBeenCalledWith("series", { id: "s1" });
    expect(page.series()).toEqual(series);
    expect(createReactiveQuery).toHaveBeenCalledWith("incidents", { seriesId: "s1" });
    expect(createReactiveQuery).toHaveBeenCalledWith("rules", { seriesId: "s1" });
    expect(page.lists()?.incidents.data()).toEqual([incident]);
    expect(page.lists()?.rules.data()).toEqual([rule]);
  });

  it.each(["", "missing"])("shows not found without subscriptions for '%s'", async (id) => {
    const { page, createReactiveQuery } = await load(id);
    expect(page.series()).toBeNull();
    expect(createReactiveQuery).not.toHaveBeenCalled();
  });

  it("cleans up on route changes and destruction, ignoring late results", async () => {
    const { page, query, paramMap, unsubscribe, createReactiveQuery } = await load();
    page.openIncident();
    let resolve!: (value: unknown) => void;
    query.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    paramMap.next(convertToParamMap({ seriesId: "slow" }));
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    expect(page.incident()).toBeNull();
    expect(page.series()).toBeUndefined();
    paramMap.next(convertToParamMap({ seriesId: "s2" }));
    resolve(series);
    await Bun.sleep(0);
    expect(page.series()?._id).toBe("s2");
    expect(createReactiveQuery).toHaveBeenCalledTimes(4);
    page.ngOnDestroy();
    expect(unsubscribe).toHaveBeenCalledTimes(4);
  });

  it("cancels, creates and edits incident penalties", async () => {
    const { page, mutation } = await load();
    page.openIncident();
    page.close();
    expect(page.incident()).toBeNull();
    page.openIncident();
    Object.assign(page.incident()!.form, fields);
    await page.saveIncident();
    expect(mutation).toHaveBeenCalledWith("createIncident", { currentUserId, seriesId: "s1", ...fields });
    expect(page.incident()).toBeNull();
    page.openIncident(page.lists()!.incidents.data()![0]);
    page.incident()!.form.name = "Collision";
    await page.saveIncident();
    expect(mutation).toHaveBeenCalledWith("updateIncident", {
      currentUserId,
      id: "incident",
      ...fields,
      name: "Collision",
    });
  });

  it("cancels and creates a rule only with a complete threshold", async () => {
    const { page, mutation, query } = await load();
    await page.openRule();
    expect(query).toHaveBeenCalledWith("classOptions", { seriesId: "s1" });
    expect(query).not.toHaveBeenCalledWith("classes", { seriesId: "s1" });
    expect(page.classes()).toEqual([{ _id: "class", className: "Pro" }]);
    page.close();
    expect(page.rule()).toBeNull();
    await page.openRule();
    Object.assign(page.rule()!.form, ruleFields);
    page.addThreshold();
    await page.saveRule();
    expect(mutation).not.toHaveBeenCalled();
    const row = page.thresholds()[0];
    row.threshold = 5;
    row.requiresReview = true;
    page.changeClasses({ id: row.id!, options: ["class"] });
    await page.saveRule();
    expect(mutation).toHaveBeenCalledWith("createRule", { currentUserId, seriesId: "s1", ...ruleFields });
    expect(mutation).toHaveBeenCalledWith("createThreshold", {
      currentUserId,
      seriesPenaltyId: "rule",
      ...threshold,
    });
    expect(page.rule()).toBeNull();
  });

  it("edits an existing threshold in place", async () => {
    const { page, mutation } = await load();
    await page.openRule(page.lists()!.rules.data()![0]);
    page.rule()!.form.penaltyName = "Meeting";
    page.thresholds()[0].threshold = 7;
    await page.saveRule();
    expect(mutation).toHaveBeenCalledWith("updateRule", {
      currentUserId,
      id: "rule",
      ...ruleFields,
      penaltyName: "Meeting",
    });
    expect(mutation).toHaveBeenCalledWith("updateThreshold", {
      currentUserId,
      id: "threshold",
      ...threshold,
      threshold: 7,
    });
    expect(mutation).toHaveBeenCalledTimes(2);
  });
});

function overview() {
  const services = setup();
  const dashboard = runInInjectionContext(injector, () => new StatisticsDashboardComponent());
  dashboard.activeTab.set("series_overview");
  dashboard.series.set([{ _id: "active", name: "Summer" }]);
  dashboard.seriesLoaded.set(true);
  dashboard.eventsLoaded.set(true);
  const flush = () => injector.get(ɵEffectScheduler).flush();
  return { dashboard, flush, ...services };
}

describe("Series overview links", () => {
  it("keeps a linked inactive series without changing active options", async () => {
    const { dashboard, query, flush } = overview();
    flush();
    await Bun.sleep(0);
    expect(dashboard.selectedSeriesName()).toBe("Winter");
    expect(dashboard.seriesOptions()).toContainEqual({ value: "s1", label: "Winter (Inactive)" });
    expect(dashboard.activeSeriesIds()).toEqual(["active"]);
    expect(query).toHaveBeenCalledWith("overview", { seriesId: "s1" });
    expect(query).not.toHaveBeenCalledWith("rules", { seriesId: "s1" });
    expect(dashboard.seriesPenaltyDefinitions()).toEqual([legendItem]);
  });

  it("ignores an inactive lookup after navigating to an active series", async () => {
    const { dashboard, queryParams, query, flush } = overview();
    flush();
    queryParams.next({ series: "active" });
    await Bun.sleep(0);
    expect(dashboard.selectedSeriesName()).toBe("Summer");
    expect(dashboard.linkedExtraSeries()).toBeNull();
    expect(query).not.toHaveBeenCalledWith("overview", { seriesId: "s1" });
  });
});

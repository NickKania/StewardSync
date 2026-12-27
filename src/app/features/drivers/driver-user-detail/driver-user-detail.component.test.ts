import "@angular/compiler";
import { DOCUMENT } from "@angular/common";
import {
  DestroyRef,
  ErrorHandler,
  NgZone,
  type ApplicationRef,
  createEnvironmentInjector,
  runInInjectionContext,
  ɵIMAGE_CONFIG,
  ɵINJECTOR_SCOPE,
  ɵNoopNgZone,
  ɵinternalCreateApplication,
} from "@angular/core";
import { ActivatedRoute } from "@angular/router";
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { BehaviorSubject } from "rxjs";

import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { ToastService } from "@core/services/toast.service";
import { DriverUserDetailComponent } from "./driver-user-detail.component";

const applications: ApplicationRef[] = [];

async function createDriverUserDetail(options: {
  params: Record<string, string>;
  queryImpl: (endpoint: string, args: Record<string, unknown>) => Promise<unknown>;
}) {
  const params$ = new BehaviorSubject<Record<string, string>>(options.params);
  const query = mock(options.queryImpl);
  const mutation = mock(async () => undefined);
  const createReactiveQuery = mock(() => ({ unsubscribe: () => {} }));

  const app = await ɵinternalCreateApplication({
    appProviders: [
      { provide: ɵINJECTOR_SCOPE, useValue: "root" },
      ErrorHandler,
      {
        provide: ɵIMAGE_CONFIG,
        useValue: {
          disableImageSizeWarning: true,
          disableImageLazyLoadWarning: true,
        },
      },
      { provide: NgZone, useClass: ɵNoopNgZone },
      { provide: DOCUMENT, useValue: {} },
    ],
  });
  applications.push(app);

  const injector = createEnvironmentInjector(
    [
      {
        provide: ConvexService,
        useValue: {
          api: {
            drivers: {
              updateNote: "drivers:updateNote",
              updateDriverClass: "drivers:updateDriverClass",
              updateDriverLicensePoints: "drivers:updateDriverLicensePoints",
              getUserProfile: "drivers:getUserProfile",
              getByIdWithUser: "drivers:getByIdWithUser",
              getDriverStats: "drivers:getDriverStats",
              getDriverClassesBySeries: "drivers:getDriverClassesBySeries",
              getPenaltyHistory: "drivers:getPenaltyHistory",
            },
            series: {
              getById: "series:getById",
              listActive: "series:listActive",
            },
            driverSeriesPenalties: {
              getDriverPenaltyDetails:
                "driverSeriesPenalties:getDriverPenaltyDetails",
            },
            users: {
              updateNote: "users:updateNote",
              list: "users:list",
            },
          },
          query,
          mutation,
          createReactiveQuery,
        },
      },
      {
        provide: AuthService,
        useValue: {
          getUserId: () => "manager-1",
          hasMinimumRole: () => false,
          hasRole: () => false,
        },
      },
      {
        provide: ToastService,
        useValue: { success: mock(), error: mock(), warning: mock() },
      },
      {
        provide: DestroyRef,
        useValue: { onDestroy: () => () => {} },
      },
      {
        provide: ActivatedRoute,
        useValue: { params: params$.asObservable() },
      },
    ],
    app.injector,
  );

  const component = runInInjectionContext(
    injector,
    () => new DriverUserDetailComponent(),
  );
  return { component, query, mutation };
}

async function initAndWaitForInitialLoad(component: DriverUserDetailComponent) {
  let initialLoad: Promise<void> | undefined;
  const originalLoad = component.load.bind(component);
  const loadSpy = spyOn(component, "load").mockImplementation(() => {
    const promise = originalLoad();
    initialLoad ??= promise;
    return promise;
  });

  try {
    component.ngOnInit();
    expect(loadSpy).toHaveBeenCalledTimes(1);
    await initialLoad;
  } finally {
    loadSpy.mockRestore();
  }
}

describe("DriverUserDetailComponent", () => {
  afterEach(() => {
    while (applications.length > 0) {
      applications.pop()?.destroy();
    }
  });

  it("shows grouped user stats from getUserProfile across multiple series without double-counting", async () => {
    const { component, query } = await createDriverUserDetail({
      params: { userId: "user-1" },
      queryImpl: async (endpoint) => {
        if (endpoint === "drivers:getUserProfile") {
          return {
            user: {
              _id: "user-1",
              name: "[TEST] Driver",
              officialName: "T. Driver",
            },
            stats: {
              reportsFiledCount: 8,
              reportsAgainstCount: 5,
              pendingReports: 1,
              finalizedReports: 3,
            },
            profiles: [
              {
                driverId: "driver-series-a",
                seriesId: "series-a",
                seriesName: "GT3 Sprint",
                driverNumber: 11,
                driverName: "Test Driver 11",
                displayName: "T. Driver",
                accumulatedLicensePoints: 2,
                reportsAgainstCount: 3,
                pendingReports: 1,
                finalizedReports: 1,
                penalties: [],
              },
              {
                driverId: "driver-series-b",
                seriesId: "series-b",
                seriesName: "Race Ban Cup",
                driverNumber: 11,
                driverName: "Test Driver 11",
                displayName: "T. Driver",
                accumulatedLicensePoints: 6,
                reportsAgainstCount: 2,
                pendingReports: 0,
                finalizedReports: 2,
                penalties: [],
              },
            ],
          };
        }
        if (endpoint === "drivers:getDriverClassesBySeries") return [];
        return null;
      },
    });

    await initAndWaitForInitialLoad(component);

    expect(component.isUserMode()).toBe(true);
    expect(
      query.mock.calls.filter(([endpoint]) => endpoint === "drivers:getUserProfile"),
    ).toHaveLength(1);
    expect(component.statsToShow()).toEqual({
      reportsFiledCount: 8,
      reportsAgainstCount: 5,
      pendingReports: 1,
      finalizedReports: 3,
    });

    // Hiding a series card does not alter the grouped user report totals.
    component.toggleDriverSelection("driver-series-b");
    expect(component.visibleProfiles()).toHaveLength(1);
    expect(component.statsToShow()).toEqual({
      reportsFiledCount: 8,
      reportsAgainstCount: 5,
      pendingReports: 1,
      finalizedReports: 3,
    });
  });

  it("round-trips user and driver notes using the documented headers", async () => {
    const { component, mutation } = await createDriverUserDetail({
      params: { userId: "user-1" },
      queryImpl: async () => ({
        user: { note: "User note" },
        profiles: [{ driverId: "abc", note: "Driver note" }],
      }),
    });
    component.userId = "user-1";
    await initAndWaitForInitialLoad(component);
    expect(component.staffNotePlaceholder()).toContain("[[USER_NOTE]]");
    expect(component.staffNotePlaceholder()).toContain("[[DRIVER_NOTE_ID:...]]");
    expect(component.staffNoteDraft()).toBe("[[USER_NOTE]]\nUser note\n\n[[DRIVER_NOTE_ID:abc]]\nDriver note");
    await component.saveStaffNote();
    expect(mutation.mock.calls).toEqual([
      ["users:updateNote", { userId: "user-1", note: "User note", currentUserId: "manager-1" }],
      ["drivers:updateNote", { driverId: "abc", note: "Driver note", currentUserId: "manager-1" }],
    ]);
  });

  it("shows standalone driver stats in driver mode", async () => {
    const { component, query, mutation } = await createDriverUserDetail({
      params: { id: "driver-series-b" },
      queryImpl: async (endpoint) => {
        if (endpoint === "drivers:getByIdWithUser") {
          return {
            _id: "driver-series-b",
            driverNumber: 11,
            driverName: "Test Driver 11",
            displayName: "T. Driver",
            championshipId: "series-b",
            userId: "user-1",
            linkedUser: { _id: "user-1", name: "[TEST] Driver" },
          };
        }
        if (endpoint === "drivers:getDriverStats") {
          return {
            reportsFiledCount: 8,
            reportsAgainstCount: 2,
            pendingReports: 0,
            finalizedReports: 2,
            accumulatedLicensePoints: 6,
            isActive: true,
          };
        }
        if (endpoint === "drivers:getDriverClassesBySeries") return [];
        if (endpoint === "drivers:getPenaltyHistory") return [];
        if (endpoint === "driverSeriesPenalties:getDriverPenaltyDetails") {
          return [];
        }
        return null;
      },
    });

    await initAndWaitForInitialLoad(component);

    expect(component.isDriverMode()).toBe(true);
    const { driverId } = component.profilesToShow()[0];
    expect(driverId).toBe("driver-series-b");
    expect(
      query.mock.calls.filter(([endpoint]) => endpoint === "drivers:getDriverStats"),
    ).toHaveLength(1);
    expect(component.statsToShow()).toEqual({
      reportsFiledCount: 8,
      reportsAgainstCount: 2,
      pendingReports: 0,
      finalizedReports: 2,
      accumulatedLicensePoints: 6,
      isActive: true,
    });
    component.setPendingDriverClass(driverId, "class");
    await component.saveInlineDriverClass(driverId);
    component.setPendingLicensePoints(driverId, 3);
    await component.saveInlineLicensePoints(driverId);
    expect(mutation).toHaveBeenCalledWith("drivers:updateDriverClass", expect.objectContaining({ driverId }));
    expect(mutation).toHaveBeenCalledWith("drivers:updateDriverLicensePoints", expect.objectContaining({ driverId }));
  });
});

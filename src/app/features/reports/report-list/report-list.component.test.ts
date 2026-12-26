import "@angular/compiler";
import { Injector, runInInjectionContext, signal } from "@angular/core";
import { ActivatedRoute, Router } from "@angular/router";
import { expect, it, mock } from "bun:test";
import { BehaviorSubject } from "rxjs";
import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { ReportListComponent } from "./report-list.component";

function setup() {
  const queryParams = new BehaviorSubject<Record<string, string>>({});
  const events = [{ _id: "a" }, { _id: "b" }];
  let emitEvents!: (rows: typeof events) => void;
  const subscribe = mock((args: { eventId: string }) => ({
    args, data: signal<{ value: string; label: string }[]>([]), unsubscribe: mock(),
  }));
  const convex = {
    api: {
      reports: { list: "reports" }, events: { list: "events" },
      series: { listActive: "series" }, races: { reportFilterOptions: "options" },
    },
    createReactiveQuery(name: string, args: { eventId: string }, emit: typeof emitEvents) {
      if (name === "options") return subscribe(args);
      if (name === "events") emitEvents = emit;
      if (!name) throw new Error("Unexpected query");
      return { unsubscribe: mock() };
    },
  };
  const injector = Injector.create({ providers: [
    { provide: ConvexService, useValue: convex },
    { provide: AuthService, useValue: { userRole: () => "steward", getUserId: () => "user" } },
    { provide: Router, useValue: { navigate: mock() } },
    { provide: ActivatedRoute, useValue: { queryParams, snapshot: { queryParams: {} } } },
  ] });
  const component = runInInjectionContext(injector, () => new ReportListComponent());
  component.ngOnInit();
  return { component, queryParams, subscribe, events, emitEvents };
}

it("waits for loaded event IDs and preserves deep-linked race selection", () => {
  const { component, queryParams, subscribe, events, emitEvents } = setup();
  queryParams.next({ event: "a", race: "r" });
  expect(subscribe).not.toHaveBeenCalled();
  emitEvents(events);
  emitEvents(events);
  queryParams.next({ event: "a", race: "r", status: "pending" });
  expect(subscribe.mock.calls).toEqual([[{ eventId: "a" }]]);
  const first = subscribe.mock.results[0].value;
  first.data.set([{ value: "r", label: "Final" }]);
  expect(component.raceOptions()[1]).toEqual({ value: "r", label: "Final" });
  expect(component.selectedRace).toBe("r");
  queryParams.next({ event: "invalid" });
  expect(first.unsubscribe).toHaveBeenCalledTimes(1);
  expect(subscribe).toHaveBeenCalledTimes(1);
  expect(component.raceOptions()).toHaveLength(1);
  component.ngOnDestroy();
});

it("releases subscriptions on event changes, series resets, removal and destroy", () => {
  const { component, queryParams, subscribe, events, emitEvents } = setup();
  emitEvents(events);
  expect(subscribe).not.toHaveBeenCalled();
  queryParams.next({ event: "a", race: "r" });
  component.selectedEvent = "b";
  component.onEventChange();
  expect(component.selectedRace).toBe("");
  expect(subscribe.mock.calls[1]).toEqual([{ eventId: "b" }]);
  subscribe.mock.results[0].value.data.set([{ value: "r", label: "Late" }]);
  expect(component.raceOptions()).toHaveLength(1);
  component.onSeriesChange();
  expect(component.raceOptions()[0].label).toBe("Select an event first");
  queryParams.next({ event: "a" });
  emitEvents([]);
  emitEvents(events);
  component.ngOnDestroy();
  queryParams.next({ event: "b" });
  expect(subscribe).toHaveBeenCalledTimes(4);
  for (const result of subscribe.mock.results) {
    expect(result.value.unsubscribe).toHaveBeenCalledTimes(1);
  }
});

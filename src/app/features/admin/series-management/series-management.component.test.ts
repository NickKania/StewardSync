import { parseTemplate, TmplAstElement, TmplAstText } from "@angular/compiler";
import { Injector, runInInjectionContext, signal } from "@angular/core";
import { describe, expect, it, mock } from "bun:test";

import type { Id } from "@convex/_generated/dataModel";
import type { SeriesManagementRow } from "@core/models/series.model";
import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { SeriesManagementComponent } from "./series-management.component";
import {
  formatDriverCountLabel,
  formatEventCountLabel,
  formatEventShortDate,
  formatSeriesDateSpan,
  getSeriesDriversLink,
  getSeriesEventsLink,
  getSeriesPenaltiesRoute,
  getSeriesStatisticsLink,
} from "./series-management.utils";

const seriesId = "winter" as Id<"series">;
const otherId = "summer" as Id<"series">;
const start = new Date(2026, 11, 6, 9).getTime();
const end = new Date(2026, 11, 20, 14).getTime();
const row: SeriesManagementRow = {
  _id: seriesId,
  name: "Winter Cup",
  createdAt: start,
  startDate: start,
  endDate: end,
  eventCount: 2,
  classCount: 3,
  nextEvent: {
    _id: "final" as Id<"events">,
    eventNumber: 2,
    trackName: "Spa",
    eventDate: end,
  },
  signedUpDriverCount: 4,
  totalDriverCount: 5,
};

describe("Series management labels", () => {
  it("handles missing dates on either side of the span", () => {
    expect(formatSeriesDateSpan(null, null)).toBe("No events");
    expect(formatSeriesDateSpan(null, end)).toBe("No events");
    expect(formatSeriesDateSpan(start, null)).toBe("No events");
    expect(formatSeriesDateSpan(0, end)).toBe("No events");
  });

  it("collapses different times on the same local day", () => {
    expect(formatSeriesDateSpan(start, new Date(2026, 11, 6, 21).getTime())).toBe("Dec 6, 2026");
  });

  it("formats both endpoints and the next event in local time", () => {
    expect(formatSeriesDateSpan(start, end)).toBe("Dec 6, 2026 – Dec 20, 2026");
    expect(formatEventShortDate(end)).toBe("Dec 20, 2026");
  });

  it.each<[number, string, string]>([
    [0, "0 drivers", "0 events"],
    [1, "1 driver", "1 event"],
    [4, "4 drivers", "4 events"],
  ])("labels counts of %i", (count, drivers, events) => {
    expect(formatDriverCountLabel(count)).toBe(drivers);
    expect(formatEventCountLabel(count)).toBe(events);
  });
});

describe("Series navigation", () => {
  it("opens the series-specific penalties page", () => {
    expect(getSeriesPenaltiesRoute(seriesId)).toEqual(["/admin/series", seriesId, "penalties"]);
  });

  it("filters statistics, drivers and events by the selected series", () => {
    const queryParams = { series: seriesId };
    expect(getSeriesStatisticsLink(seriesId)).toEqual({
      commands: ["/statistics", "series-overview"], queryParams,
    });
    expect(getSeriesDriversLink(seriesId)).toEqual({ commands: ["/drivers"], queryParams });
    expect(getSeriesEventsLink(seriesId)).toEqual({ commands: ["/events"], queryParams });
  });
});

function createComponent() {
  const api = {
    series: { listForManagement: "series:listForManagement" },
    events: { importFromSimGrid: "events:importFromSimGrid" },
    penalties: { list: "penalties:list" },
    seriesPenalties: { list: "seriesPenalties:list" },
    driverClasses: { getDriverClassesWithUsage: "classes" },
    scheduledImports: { getScheduleStatus: "schedule" },
  };
  const subscriptions: {
    name: string;
    id?: string;
    emit: (value: unknown) => void;
    unsubscribe: ReturnType<typeof mock>;
  }[] = [];
  const auth = {
    requireUserId: () => "admin",
    hasRole: () => true,
    credentialVersion: signal(1),
    loginWithDiscord: mock(async () => auth.credentialVersion.update(value => value + 1)),
  };
  const convex = {
    action: mock(async () => { throw new Error("Your session has expired. Sign in with Discord again to continue."); }),
    api,
    createReactiveQuery(name: string, args: { seriesId?: string }, onData?: (value: unknown) => void) {
      const data = signal<unknown>(undefined);
      const emit = (value: unknown) => {
        data.set(value);
        onData?.(value);
      };
      const subscription = { name, id: args.seriesId, data, error: signal(null), emit, unsubscribe: mock(() => {}) };
      subscriptions.push(subscription);
      return subscription;
    },
  };
  const injector = Injector.create({
    providers: [
      { provide: ConvexService, useValue: convex },
      { provide: AuthService, useValue: auth },
    ],
  });
  const component = runInInjectionContext(injector, () => new SeriesManagementComponent());
  component.ngOnInit();
  function query(name: string, id?: string) {
    const matches = subscriptions.filter((sub) => sub.name === name && sub.id === id);
    expect(matches).toHaveLength(1);
    return matches[0];
  }
  const emitSeries = query("series:listForManagement").emit;
  return { component, query, emitSeries, subscriptions, auth };
}

describe("SeriesManagementComponent", () => {
  it("offers reconnect only while the rejected session is still current", async () => {
    const { component, auth } = createComponent();
    const originalAlert = globalThis.alert;
    globalThis.alert = mock(() => {});
    try {
      expect(component.canManageImports()).toBe(true);
      await component.importEvents(seriesId);
      expect(component.needsDiscordReconnect()).toBe(true);
      expect(component.canManageImports()).toBe(false);
      await component.reconnectDiscord();
      expect(auth.loginWithDiscord).toHaveBeenCalledWith({ reconnect: true });
      expect(component.canManageImports()).toBe(true);

      const pending = component.importEvents(seriesId);
      auth.credentialVersion.update(value => value + 1);
      await pending;
      expect(component.needsDiscordReconnect()).toBe(false);
    } finally {
      if (originalAlert) globalThis.alert = originalAlert;
      else Reflect.deleteProperty(globalThis, "alert");
      component.ngOnDestroy();
    }
  });

  it("parses the desktop table with all six column headings in order", async () => {
    const file = Bun.file(import.meta.dir + "/series-management.component.html");
    const template = parseTemplate(await file.text(), file.name!);
    expect(template.errors).toBeNull();
    const headings: string[] = [];
    function visit(node: unknown) {
      if (node instanceof TmplAstElement && node.name === "th") {
        const label = node.children[0];
        if (label instanceof TmplAstText) headings.push(label.value.trim());
      }
      if (node && typeof node === "object") {
        if ("children" in node && Array.isArray(node.children)) node.children.forEach(visit);
        if ("branches" in node && Array.isArray(node.branches)) node.branches.forEach(visit);
      }
    }
    template.nodes.forEach(visit);
    expect(headings).toEqual(["Series", "Start / End Dates", "Next Event", "Signed Up Drivers", "Links", "Actions"]);
  });

  it("loads all management fields and reacts to updated driver and event data", () => {
    const { component, emitSeries } = createComponent();
    expect(component.loading()).toBe(true);
    emitSeries([row]);
    expect(component.loading()).toBe(false);
    expect(component.series()).toEqual([row]);
    const updated = { ...row, signedUpDriverCount: 3, nextEvent: null };
    emitSeries([updated]);
    expect(component.series()).toEqual([updated]);
  });

  it("subscribes once per expanded series for both classes and schedules and releases each once", () => {
    const { component, query, emitSeries, subscriptions } = createComponent();
    emitSeries([row]);
    emitSeries([{ ...row, _id: otherId }, { ...row, name: "New name" }]);
    component.toggleSeriesExpanded(seriesId);
    component.toggleSeriesExpanded(otherId);
    emitSeries([row, { ...row, _id: otherId }]);
    for (const id of [seriesId, otherId]) {
      query("classes", id).emit([{ displayName: id }]);
      query("schedule", id).emit({ nextRun: id === seriesId ? start : end });
      expect(component.seriesDetails().get(id)?.classes.data()).toEqual([{ displayName: id }]);
      expect(component.getScheduledImportStatus(id)?.nextRun).toBe(id === seriesId ? start : end);
    }
    emitSeries([row]);
    for (const sub of subscriptions) {
      expect(sub.unsubscribe).toHaveBeenCalledTimes(sub.id === otherId ? 1 : 0);
    }
    expect(component.seriesDetails().has(otherId)).toBe(false);
    expect(component.getScheduledImportStatus(otherId)).toBeUndefined();
    component.ngOnDestroy();
    for (const sub of subscriptions) expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("waits for fresh schedule data and discards details and edits on collapse", () => {
    const { component, query, emitSeries, subscriptions } = createComponent();
    emitSeries([row]);
    component.toggleSeriesExpanded(seriesId);
    component.openScheduleModal(seriesId);
    expect(component.showScheduleModal).toBe(false);

    const schedule = query("schedule", seriesId);
    const classes = query("classes", seriesId);
    const status = { hasEvents: true, scheduledImportDays: [1, 3], scheduledImportTime: "15:30" };
    schedule.emit(status);
    component.openScheduleModal(seriesId);
    expect(component.showScheduleModal).toBe(true);
    expect(component.scheduleForm.scheduledImportDays).toEqual([1, 3]);
    component.toggleDay(3);
    expect(status.scheduledImportDays).toEqual([1, 3]);
    schedule.emit({ ...status, isScheduledImportActive: true });
    expect(component.editableSchedule(seriesId)).toBeUndefined();

    component.toggleSeriesExpanded(seriesId);
    expect(component.showScheduleModal).toBe(false);
    component.toggleSeriesExpanded(seriesId);
    schedule.emit(status);
    classes.emit([{ displayName: "Stale" }]);
    expect(component.getScheduledImportStatus(seriesId)).toBeUndefined();
    expect(component.seriesDetails().get(seriesId)?.classes.data()).toBeUndefined();
    component.ngOnDestroy();
    for (const sub of subscriptions) expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("expands rows independently and clears expansion when a series disappears", () => {
    const { component, emitSeries } = createComponent();
    emitSeries([row, { ...row, _id: otherId }]);
    expect(component.isSeriesExpanded(seriesId)).toBe(false);
    component.toggleSeriesExpanded(seriesId);
    component.toggleSeriesExpanded(otherId);
    expect(component.isSeriesExpanded(seriesId)).toBe(true);
    component.toggleSeriesExpanded(seriesId);
    expect(component.isSeriesExpanded(seriesId)).toBe(false);
    expect(component.isSeriesExpanded(otherId)).toBe(true);
    emitSeries([]);
    expect(component.isSeriesExpanded(otherId)).toBe(false);
  });

  it("keeps regular and series penalties scoped to their respective rows", () => {
    const { component, query } = createComponent();
    const penalty = { seriesId, name: "Contact", series: row };
    const seriesPenalty = { seriesId, penaltyName: "Suspension", series: row };
    query("penalties:list").emit([penalty, { ...penalty, seriesId: otherId }]);
    query("seriesPenalties:list").emit([{ ...seriesPenalty, seriesId: otherId }, seriesPenalty]);
    expect(component.getSeriesPenalties(seriesId)).toEqual([penalty]);
    expect(component.getSeriesPenaltiesBySeries(seriesId)).toEqual([seriesPenalty]);
  });

  it("opens edit and copy dialogs for the chosen row, excluding it as a copy source", () => {
    const { component, emitSeries } = createComponent();
    const source = { ...row, _id: otherId, name: "Summer Cup" };
    emitSeries([row, source]);
    component.editSeries(row);
    expect(component.showSeriesModal).toBe(true);
    expect(component.seriesForm.name).toBe(row.name);
    component.closeSeriesModal();
    component.openCopySeriesModal(row);
    expect(component.showCopySeriesModal).toBe(true);
    expect(component.copySourceSeriesOptions()).toEqual([source]);
    component.closeCopySeriesModal();
    component.openCopySeriesModal(source);
    expect(component.copySourceSeriesOptions()).toEqual([row]);
  });
});

it("measures detail subscriptions across eleven series", () => {
  const { component, emitSeries, subscriptions } = createComponent();
  const rows = Array.from({ length: 11 }, (_, i) => ({ ...row, _id: String(i) as Id<"series"> }));
  const counts = () => ["classes", "schedule"].map(name =>
    subscriptions.filter(sub => sub.name === name && !sub.unsubscribe.mock.calls.length).length);
  emitSeries(rows);
  const stages = [counts()];
  component.toggleSeriesExpanded(rows[0]._id);
  stages.push(counts());
  component.toggleSeriesExpanded(rows[0]._id);
  stages.push(counts());
  expect(stages).toEqual([[0, 0], [1, 1], [0, 0]]);
});

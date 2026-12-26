import { describe, expect, it, mock } from "bun:test";
import type { Id } from "./_generated/dataModel";
import { getDashboardPenaltyGroups } from "./driverSeriesPenalties";
import { countSeriesDrivers, summarizeSeriesEvents } from "./lib/seriesManagement";
import { listForManagement } from "./series";

function event(eventNumber: number, eventDate: number) {
  return {
    _id: `event-${eventNumber}` as Id<"events">,
    eventNumber,
    trackName: `Track ${eventNumber}`,
    eventDate,
  };
}

const emptySchedule = {
  startDate: null,
  endDate: null,
  eventCount: 0,
  nextEvent: null,
};

describe("summarizeSeriesEvents", () => {
  it("returns an empty schedule without events", () => {
    expect(summarizeSeriesEvents([], 100)).toEqual(emptySchedule);
  });

  it("uses a single future event for both dates and the next event", () => {
    const future = event(1, 120);
    expect(summarizeSeriesEvents([future], 100)).toEqual({
      startDate: 120, endDate: 120, eventCount: 1, nextEvent: future,
    });
  });

  it("retains both dates for a single past event", () => {
    expect(summarizeSeriesEvents([event(1, 80)], 100)).toEqual({
      startDate: 80, endDate: 80, eventCount: 1, nextEvent: null,
    });
  });

  it("finds the date range and nearest future event in an unsorted schedule", () => {
    const next = event(2, 120);
    const events = [event(3, 140), event(1, 80), next];
    expect(summarizeSeriesEvents(events, 100)).toEqual({
      startDate: 80, endDate: 140, eventCount: 3, nextEvent: next,
    });
  });

  it("prefers the lower event number when dates match", () => {
    const first = event(1, 120);
    expect(summarizeSeriesEvents([event(2, 120), first], 100).nextEvent).toEqual(first);
  });

  it("includes an event starting exactly now", () => {
    const current = event(1, 100);
    expect(summarizeSeriesEvents([current], 100).nextEvent).toEqual(current);
  });

  it("leaves the original event order intact", () => {
    const events = [event(2, 120), event(1, 80)];
    const original = [...events];
    summarizeSeriesEvents(events, 100);
    expect(events).toEqual(original);
  });
});

describe("countSeriesDrivers", () => {
  it("returns zero counts without drivers", () => {
    expect(countSeriesDrivers([])).toEqual({ signedUpDriverCount: 0, totalDriverCount: 0 });
  });

  it("counts withdrawn drivers only in the total", () => {
    const drivers = [{ isActive: true }, { isActive: undefined }, { isActive: false }];
    expect(countSeriesDrivers(drivers)).toEqual({ signedUpDriverCount: 2, totalDriverCount: 3 });
  });
});

type QueryHandler = {
  _handler(ctx: unknown, args: { seriesId?: string }): Promise<unknown>;
};

it("lists enriched series in descending order using each series' indexed records", async () => {
  const series = [
    { _id: "new", name: "New" },
    { _id: "old", name: "Old", isActive: false },
  ];
  const next = event(1, Number.MAX_SAFE_INTEGER);
  const order = mock((_direction: string) => ({ collect: async () => series }));
  const lookups: string[][] = [];
  const query = mock((table: string) => {
    if (table === "series") return { order };
    return {
      withIndex(index: string, bound: (q: { eq(field: string, id: string): string }) => string) {
        const id = bound({
          eq(field, value) {
            lookups.push([table, index, field, value]);
            return value;
          },
        });
        return {
          collect: async () => {
            if (id === "old") return [];
            if (table === "driverClasses") return [{}];
            return table === "events"
              ? [{ ...next, seriesId: id }]
              : [{ isActive: false }, {}];
          },
        };
      },
    };
  });

  const result = await (listForManagement as unknown as QueryHandler)._handler({ db: { query } }, {});
  expect(order.mock.calls).toEqual([["desc"]]);
  expect(lookups).toEqual(series.flatMap(({ _id }) => [
    ["events", "by_series", "seriesId", _id],
    ["drivers", "by_championship", "championshipId", _id],
    ["driverClasses", "by_series", "seriesId", _id],
  ]));
  expect(result).toEqual([
    {
      ...series[0],
      classCount: 1,
      startDate: next.eventDate,
      endDate: next.eventDate,
      eventCount: 1,
      nextEvent: next,
      signedUpDriverCount: 1,
      totalDriverCount: 2,
    },
    { ...series[1], ...emptySchedule, classCount: 0, signedUpDriverCount: 0, totalDriverCount: 0 },
  ]);
});

it("shows inactive series penalties only when that series is requested", async () => {
  const penalty = {
    _id: "assignment",
    seriesId: "old",
    driverId: "driver",
    seriesPenaltyId: "penalty",
    seriesPenaltyThresholdId: "threshold",
    assignedAt: 100,
    isServed: false,
  };
  const db = {
    get: async (id: string) => id === "old" ? { name: "Old", isActive: false } : null,
    query(table: string) {
      const collect = async () => table === "driverSeriesPenalties" ? [penalty] : [];
      return { collect, withIndex: () => ({ collect, first: async () => null }) };
    },
  };
  const handler = (getDashboardPenaltyGroups as unknown as QueryHandler)._handler;
  expect(await handler({ db }, {})).toEqual([]);
  expect(await handler({ db }, { seriesId: "old" })).toMatchObject([
    { seriesId: "old", penalties: [{ _id: "assignment" }] },
  ]);
});

import type { Doc, Id } from "../_generated/dataModel";

export interface SeriesManagementNextEvent {
  _id: Id<"events">;
  eventNumber: number;
  trackName: string;
  eventDate: number;
}

type SeriesDriver = { isActive?: boolean };

export function summarizeSeriesEvents(
  events: readonly SeriesManagementNextEvent[],
  now: number,
) {
  const sorted = [...events].sort(
    (a, b) => a.eventDate - b.eventDate || a.eventNumber - b.eventNumber,
  );
  const next = sorted.find((event) => event.eventDate >= now);

  return {
    startDate: sorted[0]?.eventDate ?? null,
    endDate: sorted[sorted.length - 1]?.eventDate ?? null,
    eventCount: sorted.length,
    nextEvent: next
      ? {
          _id: next._id,
          eventNumber: next.eventNumber,
          trackName: next.trackName,
          eventDate: next.eventDate,
        }
      : null,
  };
}

export function countSeriesDrivers(drivers: readonly SeriesDriver[]) {
  return {
    signedUpDriverCount: drivers.filter((driver) => driver.isActive !== false).length,
    totalDriverCount: drivers.length,
  };
}

export function buildSeriesManagementRow(
  series: Doc<"series">,
  events: readonly SeriesManagementNextEvent[],
  drivers: readonly SeriesDriver[],
  now: number,
) {
  return {
    ...series,
    ...summarizeSeriesEvents(events, now),
    ...countSeriesDrivers(drivers),
  };
}

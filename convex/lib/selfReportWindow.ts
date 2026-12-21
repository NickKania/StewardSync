export interface SelfReportDateRange {
  startDate: number;
  endDate: number;
}

const HOUR_MS = 60 * 60 * 1000;

export function getSelfReportDateRange(
  eventDate: number,
  seriesEvents: readonly { eventDate: number }[],
): SelfReportDateRange {
  let nextDate = Infinity;
  for (const event of seriesEvents) {
    if (event.eventDate > eventDate && event.eventDate < nextDate) nextDate = event.eventDate;
  }
  return {
    startDate: eventDate - 6 * HOUR_MS,
    endDate: Number.isFinite(nextDate) ? nextDate : eventDate + 7 * 24 * HOUR_MS,
  };
}

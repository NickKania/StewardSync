import type { Id } from "@convex/_generated/dataModel";

const shortDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function formatEventShortDate(timestamp: number): string {
  return shortDate.format(timestamp);
}

export function formatSeriesDateSpan(startDate: number | null, endDate: number | null): string {
  if (!startDate || !endDate) return "No events";
  const start = formatEventShortDate(startDate);
  const end = formatEventShortDate(endDate);
  return start === end ? start : `${start} – ${end}`;
}

export function formatDriverCountLabel(count: number): string {
  return `${count} ${count === 1 ? "driver" : "drivers"}`;
}

export function formatEventCountLabel(count: number): string {
  return `${count} ${count === 1 ? "event" : "events"}`;
}

export function getSeriesPenaltiesRoute(seriesId: Id<"series">): string[] {
  return ["/admin/series", seriesId, "penalties"];
}

export function getSeriesStatisticsLink(seriesId: Id<"series">) {
  return { commands: ["/statistics", "series-overview"], queryParams: { series: seriesId } };
}

export function getSeriesDriversLink(seriesId: Id<"series">) {
  return { commands: ["/drivers"], queryParams: { series: seriesId } };
}

export function getSeriesEventsLink(seriesId: Id<"series">) {
  return { commands: ["/events"], queryParams: { series: seriesId } };
}

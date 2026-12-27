/**
 * Route data for protected routes that need a fallback redirect on auth failure.
 * Used by roleGuard to determine where to redirect unauthorized users.
 */
export interface RouteWithFallbackData {
  /** Navigation commands for the fallback route when auth fails */
  fallbackCommands?: readonly string[];
}

export interface RouteWithRedirectData {
  redirectCommands: readonly string[];
  legacyTabMap?: Readonly<Record<string, readonly string[]>>;
}

export const REPORT_TABS = {
  MY: "my_reports",
  FINALIZED: "finalized_reports",
  /** All reports (admin/head steward only) */
  ALL: "all_reports",
} as const;

export type ReportTabId = (typeof REPORT_TABS)[keyof typeof REPORT_TABS];

export const STATISTICS_TABS = {
  EVENT_RUNDOWN: "event_rundown",
  /** Series overview/points (head steward/event manager/league manager only) */
  SERIES_OVERVIEW: "series_overview",
  TIME_PENALTY_SUMMARY: "time_penalty_summary",
} as const;

export type StatisticsTabId =
  (typeof STATISTICS_TABS)[keyof typeof STATISTICS_TABS];

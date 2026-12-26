/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as actions from "../actions.js";
import type * as agentTokens from "../agentTokens.js";
import type * as auth from "../auth.js";
import type * as changeHistory from "../changeHistory.js";
import type * as cleanup from "../cleanup.js";
import type * as debug from "../debug.js";
import type * as discord from "../discord.js";
import type * as driverClasses from "../driverClasses.js";
import type * as driverMeetingDiscord from "../driverMeetingDiscord.js";
import type * as driverMeetingThreads from "../driverMeetingThreads.js";
import type * as driverNicknameDiscord from "../driverNicknameDiscord.js";
import type * as driverNicknames from "../driverNicknames.js";
import type * as driverSeriesPenalties from "../driverSeriesPenalties.js";
import type * as drivers from "../drivers.js";
import type * as events from "../events.js";
import type * as http from "../http.js";
import type * as lib_agentTokens from "../lib/agentTokens.js";
import type * as lib_aiMatcher from "../lib/aiMatcher.js";
import type * as lib_audit from "../lib/audit.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_deterministicMatcher from "../lib/deterministicMatcher.js";
import type * as lib_discordAuth from "../lib/discordAuth.js";
import type * as lib_discordMessage from "../lib/discordMessage.js";
import type * as lib_discordNicknames from "../lib/discordNicknames.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_formatting from "../lib/formatting.js";
import type * as lib_licensePoints from "../lib/licensePoints.js";
import type * as lib_maximumWeightMatching from "../lib/maximumWeightMatching.js";
import type * as lib_mcpProtocol from "../lib/mcpProtocol.js";
import type * as lib_mcpTools from "../lib/mcpTools.js";
import type * as lib_penalties from "../lib/penalties.js";
import type * as lib_queryCache from "../lib/queryCache.js";
import type * as lib_raceMatcher from "../lib/raceMatcher.js";
import type * as lib_reportValidation from "../lib/reportValidation.js";
import type * as lib_reportingWindow from "../lib/reportingWindow.js";
import type * as lib_reports from "../lib/reports.js";
import type * as lib_result from "../lib/result.js";
import type * as lib_selfReportAnalysis from "../lib/selfReportAnalysis.js";
import type * as lib_selfReportEvidence from "../lib/selfReportEvidence.js";
import type * as lib_selfReportParser from "../lib/selfReportParser.js";
import type * as lib_selfReportWindow from "../lib/selfReportWindow.js";
import type * as lib_seriesManagement from "../lib/seriesManagement.js";
import type * as lib_simgridCsv from "../lib/simgridCsv.js";
import type * as lib_simgridRaces from "../lib/simgridRaces.js";
import type * as lib_testMode from "../lib/testMode.js";
import type * as lib_userSessions from "../lib/userSessions.js";
import type * as mcpRead from "../mcpRead.js";
import type * as migrations from "../migrations.js";
import type * as migrations_backfillReportIds from "../migrations/backfillReportIds.js";
import type * as penalties from "../penalties.js";
import type * as raceBanReviewDiscord from "../raceBanReviewDiscord.js";
import type * as raceBanReviews from "../raceBanReviews.js";
import type * as races from "../races.js";
import type * as reportCounter from "../reportCounter.js";
import type * as reports from "../reports.js";
import type * as reviews from "../reviews.js";
import type * as scheduledImports from "../scheduledImports.js";
import type * as seed from "../seed.js";
import type * as selfReportDiscord from "../selfReportDiscord.js";
import type * as selfReportLinking from "../selfReportLinking.js";
import type * as series from "../series.js";
import type * as seriesCopy from "../seriesCopy.js";
import type * as seriesPenalties from "../seriesPenalties.js";
import type * as seriesPenaltyThresholds from "../seriesPenaltyThresholds.js";
import type * as statistics from "../statistics.js";
import type * as steamUserMappings from "../steamUserMappings.js";
import type * as testMode from "../testMode.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  actions: typeof actions;
  agentTokens: typeof agentTokens;
  auth: typeof auth;
  changeHistory: typeof changeHistory;
  cleanup: typeof cleanup;
  debug: typeof debug;
  discord: typeof discord;
  driverClasses: typeof driverClasses;
  driverMeetingDiscord: typeof driverMeetingDiscord;
  driverMeetingThreads: typeof driverMeetingThreads;
  driverNicknameDiscord: typeof driverNicknameDiscord;
  driverNicknames: typeof driverNicknames;
  driverSeriesPenalties: typeof driverSeriesPenalties;
  drivers: typeof drivers;
  events: typeof events;
  http: typeof http;
  "lib/agentTokens": typeof lib_agentTokens;
  "lib/aiMatcher": typeof lib_aiMatcher;
  "lib/audit": typeof lib_audit;
  "lib/auth": typeof lib_auth;
  "lib/deterministicMatcher": typeof lib_deterministicMatcher;
  "lib/discordAuth": typeof lib_discordAuth;
  "lib/discordMessage": typeof lib_discordMessage;
  "lib/discordNicknames": typeof lib_discordNicknames;
  "lib/errors": typeof lib_errors;
  "lib/formatting": typeof lib_formatting;
  "lib/licensePoints": typeof lib_licensePoints;
  "lib/maximumWeightMatching": typeof lib_maximumWeightMatching;
  "lib/mcpProtocol": typeof lib_mcpProtocol;
  "lib/mcpTools": typeof lib_mcpTools;
  "lib/penalties": typeof lib_penalties;
  "lib/queryCache": typeof lib_queryCache;
  "lib/raceMatcher": typeof lib_raceMatcher;
  "lib/reportValidation": typeof lib_reportValidation;
  "lib/reportingWindow": typeof lib_reportingWindow;
  "lib/reports": typeof lib_reports;
  "lib/result": typeof lib_result;
  "lib/selfReportAnalysis": typeof lib_selfReportAnalysis;
  "lib/selfReportEvidence": typeof lib_selfReportEvidence;
  "lib/selfReportParser": typeof lib_selfReportParser;
  "lib/selfReportWindow": typeof lib_selfReportWindow;
  "lib/seriesManagement": typeof lib_seriesManagement;
  "lib/simgridCsv": typeof lib_simgridCsv;
  "lib/simgridRaces": typeof lib_simgridRaces;
  "lib/testMode": typeof lib_testMode;
  "lib/userSessions": typeof lib_userSessions;
  mcpRead: typeof mcpRead;
  migrations: typeof migrations;
  "migrations/backfillReportIds": typeof migrations_backfillReportIds;
  penalties: typeof penalties;
  raceBanReviewDiscord: typeof raceBanReviewDiscord;
  raceBanReviews: typeof raceBanReviews;
  races: typeof races;
  reportCounter: typeof reportCounter;
  reports: typeof reports;
  reviews: typeof reviews;
  scheduledImports: typeof scheduledImports;
  seed: typeof seed;
  selfReportDiscord: typeof selfReportDiscord;
  selfReportLinking: typeof selfReportLinking;
  series: typeof series;
  seriesCopy: typeof seriesCopy;
  seriesPenalties: typeof seriesPenalties;
  seriesPenaltyThresholds: typeof seriesPenaltyThresholds;
  statistics: typeof statistics;
  steamUserMappings: typeof steamUserMappings;
  testMode: typeof testMode;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  shardedCounter: import("@convex-dev/sharded-counter/_generated/component.js").ComponentApi<"shardedCounter">;
};

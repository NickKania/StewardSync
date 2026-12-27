import { expect, it } from "bun:test";
import { getFunctionName } from "convex/server";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import * as tokens from "./agentTokens";
import { handleMcpHttpRequest } from "./http";
import { AGENT_READ_SCOPES, generateAgentToken, hashAgentToken, type AgentRole } from "./lib/agentTokens";
import { UserFacingError } from "./lib/errors";
import { MCP_TOOLS } from "./lib/mcpTools";
import * as read from "./mcpRead";
import * as statistics from "./statistics";

type Row = Record<string, unknown>;
function actor(effectiveRole: AgentRole = "driver") {
  return { userId: ("users_" + effectiveRole) as Id<"users">, effectiveRole, scopes: [...AGENT_READ_SCOPES] };
}
const driver = actor();
const steward = actor("steward");
const head = actor("head_steward");

function fixture() {
  const rows = new Map<string, Row>();
  function add(id: string, data: Row) {
    rows.set(id, { _id: id, ...data });
  }
  for (const { effectiveRole, userId } of [driver, steward, head]) {
    const roleId = "roles_" + effectiveRole;
    add(roleId, { name: effectiveRole, displayName: effectiveRole });
    add(userId, { name: effectiveRole, roleId, note: "private", officialName: "Official " + effectiveRole });
  }
  add("series_a", { name: "GT", isActive: true });
  add("series_b", { name: "Other", isActive: false });
  add("events_a", { seriesId: "series_a", trackName: "Spa", eventNumber: 1 });
  add("events_b", { seriesId: "series_b", trackName: "Monza", eventNumber: 2 });
  add("races_b", { eventId: "events_a", raceNumber: 2, sessionName: " Sprint " });
  add("races_a", { eventId: "events_a", raceNumber: 1 });
  add("drivers_a", {
    userId: driver.userId,
    championshipId: "series_a",
    driverName: "Ann",
    username: "Pilot",
    driverNumber: 12,
    note: "private",
  });
  add("drivers_b", {
    userId: steward.userId,
    championshipId: "series_a",
    driverName: "Bob",
    steamId: "private",
    externalId: "private",
    note: "private",
  });
  add("penalties_a", {
    seriesId: "series_a",
    name: "Contact",
    licensePoints: 4,
    selfReportLicensePointReduction: 1,
    timePenalty: 5,
  });
  add("seriesPenalties_a", { seriesId: "series_a", penaltyName: "Suspension" });
  add("seriesPenaltyThresholds_a", { seriesPenaltyId: "seriesPenalties_a", threshold: 3 });
  const assignment = {
    driverId: "drivers_a",
    seriesId: "series_a",
    seriesPenaltyId: "seriesPenalties_a",
    seriesPenaltyThresholdId: "seriesPenaltyThresholds_a",
    isServed: false,
  };
  add("driverSeriesPenalties_a", assignment);
  for (const key of ["a", "b", "c"])
    add("raceBanReviews_" + key, {
      ...assignment,
      status: "open",
      driverId: "drivers_" + key,
      notes: "private",
      userId: key === "c" ? driver.userId : undefined,
    });
  function report(id: number, status: string, extra: Row = {}) {
    add("reports_" + id, {
      reportId: id,
      reportDate: id,
      status,
      isFinalized: status === "finalized",
      raceId: "races_a",
      eventId: "events_a",
      reportedDriverId: "drivers_b",
      description: "Corner",
      lap: "2",
      turn: "1",
      officialNotes: "private",
      ...extra,
    });
  }
  report(11, "pending", { description: "Hidden" });
  report(12, "reviewed", { reportingUserId: driver.userId });
  report(13, "pending", { reportingDriverId: "drivers_a" });
  report(14, "rejected", { reportedDriverId: "drivers_a" });
  report(15, "finalized", {
    atFaultDriverId: "drivers_a",
    appliedPenalty: "penalties_a",
    isSelfReport: true,
    finalDecision: "Contact",
  });
  report(16, "finalized");
  report(17, "pending", { atFaultDriverId: "drivers_a" });
  add("reviews_a", {
    userId: steward.userId,
    reportId: "reports_12",
    reviewNotes: "private",
    incidentDescription: "private",
    recommendedPenalty: "penalties_a",
    candidateForStandardization: true,
    isAdjusted: true,
    adjustedReason: "Correction",
    atFaultDriverId: "drivers_b",
  });
  add("changeHistory_a", { tableName: "reports", documentId: "reports_12", fromValue: "private" });
  const db = {
    get: async (id: string) => rows.get(id) ?? null,
    patch: async (id: string, data: Row) => Object.assign(rows.get(id)!, data),
    normalizeId: (table: string, id: string) => (id.startsWith(table + "_") ? id : null),
    query(table: string) {
      let matches = [...rows].filter(([id]) => id.startsWith(table + "_")).map(([, r]) => r);
      const index = {
        eq(key: string, value: unknown) {
          matches = matches.filter((r) => r[key] === value);
          return index;
        },
      };
      const query = {
        withIndex(_name: string, filter: (q: typeof index) => unknown) {
          filter(index);
          return query;
        },
        collect: async () => matches,
        unique: async () => matches[0] ?? null,
      };
      return query;
    },
  };
  return { ctx: { db } as unknown as MutationCtx, add, rows };
}

it("restricts series, events and status counts to visible data", async () => {
  const { ctx } = fixture();
  expect((await read.listSeries._handler(ctx, driver)).map((s) => s.name)).toEqual(["GT"]);
  expect(await read.listSeries._handler(ctx, steward)).toHaveLength(2);
  expect(await read.listEvents._handler(ctx, { ...steward, activeSeriesOnly: true })).toHaveLength(1);
  expect(await read.listEvents._handler(ctx, driver)).toMatchObject([{ seriesName: "GT", raceCount: 2 }]);
  await expect(read.getSeriesDetails._handler(ctx, { ...driver, seriesId: "series_b" })).rejects.toThrow(
    "Series not found",
  );
  await expect(read.getEventDetails._handler(ctx, { ...driver, eventId: "events_b" })).rejects.toThrow(
    "Event not found",
  );
  const event = await read.getEventDetails._handler(ctx, { ...driver, eventId: "events_a" });
  expect(event.races.map((r) => r.sessionName)).toEqual(["Race 1", "Sprint"]);
  expect(event.reportStatusCounts.total).toBe(3);
  expect(await read.getSeriesDetails._handler(ctx, { ...driver, seriesId: "series_a" })).toMatchObject({
    driverCount: 2,
    eventCount: 1,
    seriesPenalties: [{ thresholds: [{ threshold: 3 }] }],
  });
});

it("limits profiles to linked drivers and computes effective points and penalties", async () => {
  const { ctx } = fixture();
  expect(await read.listDrivers._handler(ctx, driver)).toMatchObject([
    { _id: "drivers_a", displayName: "Official driver" },
  ]);
  expect(await read.listDrivers._handler(ctx, { ...driver, search: "pIL" })).toHaveLength(1);
  expect(await read.listDrivers._handler(ctx, { ...driver, search: "Bob" })).toHaveLength(0);
  await expect(read.getDriverProfile._handler(ctx, { ...driver, driverId: "drivers_b" })).rejects.toThrow(
    "Driver not found",
  );
  const profile = await read.getDriverProfile._handler(ctx, { ...driver, driverId: "drivers_a" });
  expect(profile.stats).toEqual({
    reportsFiled: 1,
    reportedAgainst: 1,
    atFaultCount: 2,
    finalizedAtFaultCount: 1,
    totalLicensePoints: 3,
  });
  expect(profile.assignedSeriesPenalties[0]).toMatchObject({
    seriesPenaltyName: "Suspension",
    threshold: 3,
    isServed: false,
  });
  expect(profile.recentPenaltyHistory[0].appliedPenalty?.name).toBe("Contact");
  const standings = await read.getSeriesStandingsPenalties._handler(ctx, {
    ...steward,
    seriesId: "series_a",
  });
  expect(standings[0]).toMatchObject({
    driverId: "drivers_a",
    totalLicensePoints: 3,
    unservedPenaltyCount: 1,
  });
});

it("filters every report involvement path before pagination and redacts private fields", async () => {
  const { ctx } = fixture();
  const result = await read.listReports._handler(ctx, driver);
  expect(result.reports.map((r) => r.reportId)).toEqual([15, 13, 12]);
  expect(JSON.stringify(result)).not.toContain("private");
  await expect(read.getReportDetails._handler(ctx, { ...driver, reportId: 11 })).rejects.toThrow(
    "Report not found",
  );
  for (const reportId of [14, 16, 17]) {
    await expect(read.getReportDetails._handler(ctx, { ...driver, reportId })).rejects.toThrow("Report not found");
  }
  for (const args of [{ id: "reports_12" }, { reportId: 12 }, { reportId: 15 }]) {
    const report = await read.getReportDetails._handler(ctx, { ...driver, ...args, includeHistory: true });
    expect(report).not.toHaveProperty("reviews");
    expect(report).not.toHaveProperty("changeHistory");
    expect(JSON.stringify(report)).not.toContain("private");
  }
  expect(await read.listReports._handler(ctx, { ...driver, limit: 2, offset: 2 })).toMatchObject({
    total: 3,
    limit: 2,
    offset: 2,
    hasMore: false,
    reports: [{ reportId: 12 }],
  });
  expect(
    await read.listReports._handler(ctx, {
      ...driver,
      status: "finalized",
      search: "CONTACT",
      isSelfReport: true,
    }),
  ).toMatchObject({ total: 1, hasMore: false, reports: [{ reportId: 15, appliedPenaltyName: "Contact" }] });
  expect((await read.listReports._handler(ctx, { ...driver, search: "16" })).total).toBe(0);
  expect(await read.listReports._handler(ctx, { ...steward, limit: 200 })).toMatchObject({
    total: 7,
    limit: 100,
  });
});

it("hydrates staff reviews and history independently of lookup method", async () => {
  const { ctx } = fixture();
  const args = { ...steward, includeHistory: true };
  const report = await read.getReportDetails._handler(ctx, { ...args, id: "reports_12" });
  expect(report).toEqual(await read.getReportDetails._handler(ctx, { ...args, reportId: 12 }));
  expect(report).toMatchObject({
    reviews: [{ stewardName: "Official steward", recommendedPenaltyName: "Contact" }],
    changeHistory: [{ fromValue: "private" }],
  });
  expect(
    await read.getReportDetails._handler(ctx, { ...args, reportId: 12, scopes: ["read:reports"] }),
  ).not.toHaveProperty("reviews");
  await expect(read.getReportDetails._handler(ctx, steward)).rejects.toThrow(UserFacingError);
  await expect(read.getReportDetails._handler(ctx, { ...steward, id: "events_a" })).rejects.toThrow(
    "Invalid report ID",
  );
  await expect(read.listReports._handler(ctx, { ...driver, seriesId: "bad" })).rejects.toThrow(
    UserFacingError,
  );
});

it("checks staff roles and scopes and hydrates filtered queue and review statistics", async () => {
  const { ctx } = fixture();
  for (const query of [
    read.getReportQueueSummary,
    read.listReviews,
    read.getReviewStatistics,
    read.listStewards,
  ]) {
    await expect(query._handler(ctx, driver)).rejects.toThrow("Insufficient");
    await expect(query._handler(ctx, { ...steward, scopes: [] })).rejects.toThrow("Insufficient");
  }
  expect(await read.getReportQueueSummary._handler(ctx, { ...steward, eventId: "events_a" })).toEqual({
    total: 7,
    reviewed: 1,
    pending: 3,
    rejected: 1,
    finalized: 2,
    readyForFinalization: 1,
  });
  expect(
    await read.listReviews._handler(ctx, {
      ...steward,
      seriesId: "series_a",
      search: "CORR",
      candidateForStandardization: true,
      stewardUserId: steward.userId,
      recommendedPenalty: "penalties_a",
    }),
  ).toMatchObject({
    total: 1,
    reviews: [{ report: { reportId: 12, trackName: "Spa" }, atFaultDriverName: "Official steward" }],
  });
  expect(await read.getReviewStatistics._handler(ctx, steward)).toMatchObject({
    totalReviews: 1,
    uniqueReportsReviewed: 1,
    standardizationCandidates: 1,
    adjustedReviews: 1,
    bySteward: [{ reviewCount: 1 }],
  });
  expect(await read.listStewards._handler(ctx, steward)).toHaveLength(2);
  expect(JSON.stringify(await read.listStewards._handler(ctx, steward))).not.toContain("private");
  expect(await read.getOverviewResource._handler(ctx, { ...driver, scopes: [] })).toEqual({
    effectiveRole: "driver",
    mode: "read_only",
  });
});

it("restricts race ban management to head stewards and above", async () => {
  const { ctx } = fixture();
  const mine = await read.listRaceBanReviews._handler(ctx, driver);
  expect(mine.map((r) => r.driverId)).toEqual(["drivers_a", "drivers_c"]);
  expect(JSON.stringify(mine)).not.toContain("private");
  expect(await read.listRaceBanReviews._handler(ctx, steward)).toMatchObject([
    { driverId: "drivers_b", threshold: 3 },
  ]);
  expect(await read.listRaceBanReviews._handler(ctx, head)).toHaveLength(3);
});

async function endpoint() {
  const { ctx, add, rows } = fixture();
  const token = generateAgentToken();
  const id = "agentTokens_a";
  add(id, {
    createdByUserId: head.userId,
    createdAt: Date.now(),
    roleScope: "steward",
    name: "Assistant",
    scopes: [...steward.scopes],
    tokenHash: await hashAgentToken(token),
  });
  const record = rows.get(id)!;
  const calls: string[] = [];
  const modules = { agentTokens: tokens, mcpRead: read, statistics };
  const action = {
    runQuery(ref: Parameters<typeof getFunctionName>[0], args: never) {
      const name = getFunctionName(ref);
      calls.push(name);
      const [module, key] = name.split(":");
      const queries = modules[module as keyof typeof modules] as unknown as Record<
        string,
        { _handler: (ctx: MutationCtx, args: never) => Promise<unknown> }
      >;
      return queries[key]._handler(ctx, args);
    },
    runMutation(ref: Parameters<typeof getFunctionName>[0], args: never) {
      const name = getFunctionName(ref);
      calls.push(name);
      if (name !== "agentTokens:touchLastUsed") throw new Error("Unexpected mutation");
      return tokens.touchLastUsed._handler(ctx, args);
    },
  } as unknown as ActionCtx;
  function request(method: string, path = "/mcp", body?: string, authorization?: string) {
    return handleMcpHttpRequest(
      action,
      new Request("https://example.test" + path, {
        method,
        body,
        headers: authorization ? { Authorization: authorization } : {},
      }),
    );
  }
  const post = (body: string) => request("POST", "/mcp", body, "bEaReR " + token);
  const rpc = (method: string, params: Row = {}) =>
    post(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
  return { request, post, rpc, record, calls, token, action };
}

it("handles health checks, CORS preflight, and unsupported GET", async () => {
  const { request } = await endpoint();
  const health = await request("GET", "/mcp/health");
  expect(health.status).toBe(200);
  expect(await health.json()).toMatchObject({ mode: "read_only", phase: 1, status: "ok" });
  const options = await request("OPTIONS");
  expect(options.status).toBe(204);
  expect(options.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(options.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
  const get = await request("GET");
  expect(get.status).toBe(405);
  expect(get.headers.get("Allow")).toBe("POST, OPTIONS");
});

it("rejects missing, malformed, unknown, expired and revoked credentials identically", async () => {
  const { request, record, post, calls } = await endpoint();
  const responses = [];
  for (const header of [undefined, "Bearer invalid", "Bearer " + generateAgentToken()])
    responses.push(await request("POST", "/mcp", "{}", header));
  record.expiresAt = 1;
  responses.push(await post("{}"));
  delete record.expiresAt;
  record.revokedAt = 1;
  responses.push(await post("{}"));
  for (const response of responses) {
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe('Bearer realm="StewardSync MCP"');
    expect(await response.json()).toMatchObject({ id: null, error: { code: -32001 } });
  }
  expect(calls).not.toContain("agentTokens:touchLastUsed");
});

it("negotiates MCP, handles notifications, lists and executes tools, and throttles usage", async () => {
  const { rpc, post, calls, record, token } = await endpoint();
  const init = await rpc("initialize", { protocolVersion: "2025-03-26" });
  expect(init.headers.get("MCP-Protocol-Version")).toBe("2025-03-26");
  expect(await init.json()).toMatchObject({ result: { protocolVersion: "2025-03-26" } });
  const notification = await post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  expect(notification.status).toBe(202);
  expect(await notification.text()).toBe("");
  const tools = await (await rpc("tools/list")).json();
  expect(tools.result.tools).toHaveLength(MCP_TOOLS.length);
  const info = await (await rpc("tools/call", { name: "get_connection_info" })).json();
  expect(info.result.structuredContent).toMatchObject({
    connectionName: "Assistant",
    mode: "read_only",
    effectiveRole: "steward",
  });
  expect(JSON.stringify(info)).not.toContain(token);
  expect(JSON.stringify(info)).not.toContain("tokenHash");
  const result = await (await rpc("tools/call", { name: "list_reports", arguments: { limit: 1 } })).json();
  expect(result.result.structuredContent).toMatchObject({ total: 7, limit: 1 });
  expect(calls.filter((n) => n === "agentTokens:touchLastUsed")).toHaveLength(1);
  record.lastUsedAt = Date.now() - 60001;
  await rpc("ping");
  expect(calls.filter((n) => n === "agentTokens:touchLastUsed")).toHaveLength(2);
});

it("serves every resource kind, verifies statistics IDs, and protects assessment text", async () => {
  const { rpc, record, calls } = await endpoint();
  for (const path of [
    "overview",
    "series",
    "events",
    "series/series_a",
    "drivers/drivers_a",
    "reports/12",
    "reports/reports_12",
    "events/events_a/rundown",
  ]) {
    const uri = "stewardsync://" + path;
    const response = await (await rpc("resources/read", { uri })).json();
    expect(response.result?.contents?.[0]).toMatchObject({ uri, mimeType: "application/json" });
    const data = JSON.parse(response.result.contents[0].text);
    if (path === "overview") expect(data.reportStatusCounts.total).toBe(7);
  }
  const call = async (name: string, eventId: string) =>
    (await (await rpc("tools/call", { name, arguments: { eventId } })).json()).result;
  expect((await call("get_event_time_penalties", "bad")).content[0].text).toContain("Invalid event ID");
  expect(calls).not.toContain("statistics:getEventTimePenaltySummaryInternal");
  expect((await call("get_event_time_penalties", "events_a")).isError).toBe(false);
  expect(calls).toContain("statistics:getEventTimePenaltySummaryInternal");
  record.scopes = ["read:statistics"];
  const rundown = await call("get_event_rundown", "events_a");
  expect(rundown.isError).toBe(false);
  expect(JSON.stringify(rundown)).not.toContain("private");
  expect(JSON.stringify(rundown)).not.toContain("Correction");
});

it("rejects malformed JSON and counts UTF-8 bytes before parsing", async () => {
  const { post } = await endpoint();
  const invalid = await post("{");
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ error: { code: -32700 } });
  expect((await post("é".repeat(131073))).status).toBe(413);
  expect((await post(" ".repeat(262142) + "{}")).status).toBe(200);
});

it("keeps reads available when usage tracking fails", async () => {
  const { rpc, action } = await endpoint();
  action.runMutation = async () => {
    throw new Error("Unavailable");
  };
  expect(await (await rpc("ping")).json()).toMatchObject({ result: {} });
});

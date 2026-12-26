import { handleSessionRequest } from "./lib/sessionHttp";
import { httpRouter, type ApiFromModules, type FunctionArgs } from "convex/server";
import { ConvexError } from "convex/values";
import { api, internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import {
  AGENT_TOKEN_LAST_USED_THROTTLE_MS,
  hashAgentToken,
  isValidAgentTokenFormat,
} from "./lib/agentTokens";
import { UserFacingError } from "./lib/errors";
import { handleMcpJsonRpcPayload, type McpExecutionBackend } from "./lib/mcpProtocol";
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  getAuthorizedTools,
  matchResourceUri,
  type McpToolName,
} from "./lib/mcpTools";

type Reads = ApiFromModules<{
  mcpRead: typeof import("./mcpRead");
  agentTokens: Pick<typeof import("./agentTokens"), "authenticateToken" | "touchLastUsed">;
}>;
const refs: Reads = internal as unknown as Reads;
const statistics: ApiFromModules<{ statistics: typeof import("./statistics") }>["statistics"] =
  (internal as unknown as ApiFromModules<{ statistics: typeof import("./statistics") }>).statistics;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept, MCP-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};
const server = { server: MCP_SERVER_NAME, version: MCP_SERVER_VERSION, phase: 1 };
const MAX_BYTES = 262_144;

function failure(status: number, code: number, message: string) {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code, message } },
    {
      status,
      headers: { ...cors, ...(status === 401 && { "WWW-Authenticate": 'Bearer realm="StewardSync MCP"' }) },
    },
  );
}

async function authenticate(ctx: ActionCtx, request: Request) {
  const token = /^Bearer +([^ ]+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token || !isValidAgentTokenFormat(token)) return null;
  const record = await ctx.runQuery(refs.agentTokens.authenticateToken, {
    tokenHash: await hashAgentToken(token),
  });
  if (!record) return null;
  const now = Date.now();
  if (!record.lastUsedAt || now - record.lastUsedAt >= AGENT_TOKEN_LAST_USED_THROTTLE_MS) {
    try {
      await ctx.runMutation(refs.agentTokens.touchLastUsed, { tokenId: record.tokenId, usedAt: now });
    } catch {
      console.warn("Unable to update MCP token usage.");
    }
  }
  return record;
}

type QueryTool = Exclude<
  McpToolName,
  "get_connection_info" | "get_event_rundown" | "get_event_time_penalties"
>;
const queries = {
  list_series: refs.mcpRead.listSeries,
  get_series_details: refs.mcpRead.getSeriesDetails,
  list_events: refs.mcpRead.listEvents,
  get_event_details: refs.mcpRead.getEventDetails,
  list_drivers: refs.mcpRead.listDrivers,
  get_driver_profile: refs.mcpRead.getDriverProfile,
  list_reports: refs.mcpRead.listReports,
  get_report_details: refs.mcpRead.getReportDetails,
  get_report_queue_summary: refs.mcpRead.getReportQueueSummary,
  list_reviews: refs.mcpRead.listReviews,
  get_review_statistics: refs.mcpRead.getReviewStatistics,
  get_series_standings_penalties: refs.mcpRead.getSeriesStandingsPenalties,
  list_race_ban_reviews: refs.mcpRead.listRaceBanReviews,
  list_stewards: refs.mcpRead.listStewards,
} satisfies Record<QueryTool, Reads["mcpRead"][keyof Reads["mcpRead"]]>;

function makeBackend(
  ctx: ActionCtx,
  record: NonNullable<Awaited<ReturnType<typeof authenticate>>>,
): McpExecutionBackend {
  const { userId, effectiveRole, scopes } = record;
  const actor = { userId, effectiveRole, scopes };
  const executeTool: McpExecutionBackend["executeTool"] = async (auth, name, args) => {
    try {
      if (name === "get_connection_info")
        return {
          ...server,
          mode: auth.mode,
          connectionName: auth.tokenName,
          effectiveRole,
          scopes,
          availableTools: getAuthorizedTools(auth).map((t) => t.name),
        };
      if (name === "get_event_rundown" || name === "get_event_time_penalties") {
        const eventId = await ctx.runQuery(refs.mcpRead.verifyStatisticsEvent, {
          ...actor,
          eventId: String(args["eventId"]),
        });
        if (name === "get_event_time_penalties")
          return await ctx.runQuery(statistics.getEventTimePenaltySummaryInternal, { eventId });
        const races = await ctx.runQuery(statistics.getEventRundownInternal, { eventId });
        if (scopes.includes("read:reviews")) return races;
        // The existing rundown derives provisional incident text from steward assessments.
        return races.map((race) => ({
          ...race,
          reports: race.reports.map(({ adjustedReason, ...report }) =>
            report.isFinalized ? report : { ...report, incidentDescription: "" },
          ),
        }));
      }
      const ref = queries[name];
      // Protocol validation has checked tool-specific fields. Always overwrite actor fields.
      return await ctx.runQuery(ref, { ...args, ...actor } as FunctionArgs<typeof ref>);
    } catch (error) {
      // Convex preserves error data, but drops custom subclass names across calls.
      if (error instanceof ConvexError && typeof error.data === "string")
        throw new UserFacingError(error.data);
      throw error;
    }
  };
  return {
    executeTool,
    async readResource(auth, uri) {
      const match = matchResourceUri(uri);
      if (!match) throw new UserFacingError("Resource not found.");
      let data: unknown;
      switch (match.kind) {
        case "overview":
          data = await ctx.runQuery(refs.mcpRead.getOverviewResource, actor);
          break;
        case "series_list":
          data = await executeTool(auth, "list_series", {});
          break;
        case "events_list":
          data = await executeTool(auth, "list_events", {});
          break;
        case "series":
          data = await executeTool(auth, "get_series_details", { seriesId: match.seriesId });
          break;
        case "driver":
          data = await executeTool(auth, "get_driver_profile", { driverId: match.driverId });
          break;
        case "event_rundown":
          data = await executeTool(auth, "get_event_rundown", { eventId: match.eventId });
          break;
        case "report":
          data = await executeTool(
            auth,
            "get_report_details",
            /^\d+$/.test(match.reportId) ? { reportId: Number(match.reportId) } : { id: match.reportId },
          );
          break;
      }
      return { uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) };
    },
  };
}

async function readBody(request: Request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) return text + decoder.decode();
    bytes += chunk.value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
}

export async function handleMcpHttpRequest(ctx: ActionCtx, request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/mcp/health" && request.method === "GET")
    return Response.json(
      { status: "ok", ...server, mode: "read_only", protocolVersions: MCP_SUPPORTED_PROTOCOL_VERSIONS },
      { headers: cors },
    );
  if (path !== "/mcp") return new Response(null, { status: 404, headers: cors });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST")
    return Response.json(
      { message: "Stateless Streamable HTTP uses POST /mcp." },
      { status: 405, headers: { ...cors, Allow: "POST, OPTIONS" } },
    );
  const auth = await authenticate(ctx, request);
  if (!auth) return failure(401, -32001, "Invalid, expired, or revoked MCP agent token.");
  const body = await readBody(request);
  if (body === null) return failure(413, -32600, "Payload too large.");
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return failure(400, -32700, "Parse error");
  }
  const result = await handleMcpJsonRpcPayload(payload, auth, makeBackend(ctx, auth));
  const headers = {
    ...cors,
    "MCP-Protocol-Version": result.protocolVersion,
    "Content-Type": "application/json",
  };
  return new Response(result.status === 202 ? null : JSON.stringify(result.body), {
    status: result.status,
    headers,
  });
}

const http = httpRouter();
http.route({ path: "/api/session", method: "POST", handler: httpAction(handleSessionRequest) });
const handler = httpAction(handleMcpHttpRequest);
http.route({ path: "/mcp/health", method: "GET", handler });
for (const method of ["OPTIONS", "GET", "POST"] as const) http.route({ path: "/mcp", method, handler });
export default http;

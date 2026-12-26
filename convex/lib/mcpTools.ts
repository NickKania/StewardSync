export type AgentRole =
  | "driver"
  | "steward"
  | "head_steward"
  | "event_manager"
  | "league_manager";
export type AgentReadScope =
  | "read:series"
  | "read:events"
  | "read:drivers"
  | "read:reports"
  | "read:reviews"
  | "read:statistics"
  | "read:race_ban_reviews"
  | "read:users";
export interface AgentAuthContext {
  tokenId: string;
  tokenName: string;
  userId: string;
  effectiveRole: AgentRole;
  scopes: AgentReadScope[];
  mode: "read_only";
}

export const MCP_SERVER_NAME = "stewardsync-mcp";
export const MCP_SERVER_VERSION = "1.0.0";
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
export const MCP_DEFAULT_PROTOCOL_VERSION = "2025-06-18";

interface Access {
  requiredScope: AgentReadScope | null;
  minRole: AgentRole;
}

const roles: AgentRole[] = [
  "driver",
  "steward",
  "head_steward",
  "event_manager",
  "league_manager",
];

export function canAccess(auth: AgentAuthContext, item: Access) {
  return (
    roles.indexOf(auth.effectiveRole) >= roles.indexOf(item.minRole) &&
    (item.requiredScope === null || auth.scopes.includes(item.requiredScope))
  );
}

const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export interface McpToolDefinition extends Access {
  name: McpToolName;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: typeof annotations;
}

interface Field {
  type: "string" | "number" | "boolean";
  enum?: string[];
  minimum?: number;
  maximum?: number;
  default?: number;
}

const str: Field = { type: "string" };
const bool: Field = { type: "boolean" };
const limit: Field = { type: "number", minimum: 1, maximum: 200, default: 50 };
const offset: Field = { type: "number", minimum: 0 };
const filters = { seriesId: str, eventId: str };

function tool<N extends string>(
  name: N,
  title: string,
  description: string,
  requiredScope: AgentReadScope | null,
  minRole: AgentRole,
  properties: Record<string, Field>,
  required?: string[],
) {
  return {
    name,
    title,
    description,
    requiredScope,
    minRole,
    annotations,
    inputSchema: {
      type: "object",
      properties,
      additionalProperties: false,
      ...(required && { required }),
      ...(name === "get_report_details" && {
        anyOf: [{ required: ["id"] }, { required: ["reportId"] }],
      }),
    },
  };
}

export const MCP_TOOLS = [
  tool(
    "get_connection_info",
    "Connection info",
    "Show the authenticated connection, read-only mode, effective role, scopes and accessible tools.",
    null,
    "driver",
    {},
  ),
  tool(
    "list_series",
    "List series",
    "List racing series, optionally limited to active series.",
    "read:series",
    "driver",
    { activeOnly: bool },
  ),
  tool(
    "get_series_details",
    "Series details",
    "Get driver classes, penalty definitions, series penalties, thresholds and event and driver counts.",
    "read:series",
    "driver",
    { seriesId: str },
    ["seriesId"],
  ),
  tool(
    "list_events",
    "List events",
    "List events by series or across active series.",
    "read:events",
    "driver",
    { seriesId: str, activeSeriesOnly: bool, limit },
  ),
  tool(
    "get_event_details",
    "Event details",
    "Get event and series information, ordered races and sessions, and report counts by status.",
    "read:events",
    "driver",
    { eventId: str },
    ["eventId"],
  ),
  tool(
    "list_drivers",
    "List drivers",
    "Search the driver directory. Drivers can only see their linked drivers.",
    "read:drivers",
    "driver",
    { seriesId: str, search: str, activeOnly: bool, limit },
  ),
  tool(
    "get_driver_profile",
    "Driver profile",
    "Get class, series, license points, report and incident statistics, penalty history and assigned series penalties.",
    "read:drivers",
    "driver",
    { driverId: str },
    ["driverId"],
  ),
  tool(
    "list_reports",
    "List reports",
    "Search incident reports. Drivers see reports they filed and finalized reports involving their linked drivers.",
    "read:reports",
    "driver",
    {
      ...filters,
      raceId: str,
      status: {
        ...str,
        enum: ["pending", "reviewed", "finalized", "rejected"],
      },
      driverId: str,
      search: str,
      isSelfReport: bool,
      limit,
      offset,
    },
  ),
  tool(
    "get_report_details",
    "Report details",
    "Get a report by Convex id or numeric reportId. Only staff with read:reviews can see reviews.",
    "read:reports",
    "driver",
    {
      id: str,
      reportId: { type: "number" },
      includeHistory: bool,
    },
  ),
  tool(
    "get_report_queue_summary",
    "Report queue summary",
    "Count pending, reviewed and ready for finalization, finalized and rejected reports.",
    "read:reports",
    "steward",
    filters,
  ),
  tool(
    "list_reviews",
    "List reviews",
    "Search steward reviews by report, series, event, steward, standardization candidacy or recommended penalty.",
    "read:reviews",
    "steward",
    {
      ...filters,
      reportId: str,
      stewardUserId: str,
      search: str,
      candidateForStandardization: bool,
      recommendedPenalty: str,
      limit,
      offset,
    },
  ),
  tool(
    "get_review_statistics",
    "Review statistics",
    "Get review totals, per-steward counts, standardization candidates and adjustment counts.",
    "read:reviews",
    "steward",
    filters,
  ),
  tool(
    "get_event_rundown",
    "Event rundown",
    "Get incidents by race with drivers, classes, penalties, time penalties, license points and finalization status.",
    "read:statistics",
    "steward",
    { eventId: str },
    ["eventId"],
  ),
  tool(
    "get_event_time_penalties",
    "Event time penalties",
    "Summarize time penalties by race and driver.",
    "read:statistics",
    "steward",
    { eventId: str },
    ["eventId"],
  ),
  tool(
    "get_series_standings_penalties",
    "Series standings penalties",
    "Get license points, assigned series penalties and unserved penalties by driver.",
    "read:statistics",
    "steward",
    { seriesId: str },
    ["seriesId"],
  ),
  tool(
    "list_race_ban_reviews",
    "Race ban reviews",
    "List race ban reviews. Only head stewards and higher roles can see reviews beyond their linked drivers.",
    "read:race_ban_reviews",
    "driver",
    {
      seriesId: str,
      status: { ...str, enum: ["open", "scheduled", "completed"] },
      driverId: str,
      limit,
    },
  ),
  tool(
    "list_stewards",
    "List stewards",
    "List staff display names and roles.",
    "read:users",
    "steward",
    { role: { ...str, enum: roles.slice(1) } },
  ),
];

export type McpToolName = (typeof MCP_TOOLS)[number]["name"];

function resource(
  name: string,
  requiredScope: AgentReadScope | null,
  minRole: AgentRole = "driver",
) {
  return { name, requiredScope, minRole, mimeType: "application/json" };
}

export const MCP_RESOURCES = [
  { uri: "stewardsync://overview", ...resource("Overview", null) },
  { uri: "stewardsync://series", ...resource("Series", "read:series") },
  { uri: "stewardsync://events", ...resource("Events", "read:events") },
] as const;

export const MCP_RESOURCE_TEMPLATES = [
  {
    uriTemplate: "stewardsync://series/{seriesId}",
    ...resource("Series details", "read:series"),
  },
  {
    uriTemplate: "stewardsync://events/{eventId}/rundown",
    ...resource("Event rundown", "read:statistics", "steward"),
  },
  {
    uriTemplate: "stewardsync://reports/{reportId}",
    ...resource("Report details", "read:reports"),
  },
  {
    uriTemplate: "stewardsync://drivers/{driverId}",
    ...resource("Driver profile", "read:drivers"),
  },
] as const;

interface Prompt {
  name: string;
  description: string;
  arguments: { name: string; required: boolean }[];
  requiredScopes: AgentReadScope[];
  minRole: AgentRole;
}

export const MCP_PROMPTS: Prompt[] = [
  {
    name: "event_post_race_briefing",
    description:
      "Prepare a post-race briefing by race using event details, rundown and reports. Separate finalized rulings from open incidents.",
    arguments: [{ name: "eventId", required: true }],
    requiredScopes: ["read:events", "read:statistics", "read:reports"],
    minRole: "steward",
  },
  {
    name: "driver_incident_dossier",
    description:
      "Summarize the driver profile and visible incident reports, identifying outcomes and unresolved cases for the requested series if specified.",
    arguments: [
      { name: "driverId", required: true },
      { name: "seriesId", required: false },
    ],
    requiredScopes: ["read:drivers", "read:reports"],
    minRole: "driver",
  },
  {
    name: "review_queue_triage",
    description:
      "Use the queue summary and report list to group pending reports and cases ready for finalization. Suggest priorities without changing any reports.",
    arguments: [{ name: "seriesId", required: false }],
    requiredScopes: ["read:reports"],
    minRole: "steward",
  },
];

export function getAuthorizedTools(
  auth: AgentAuthContext,
): McpToolDefinition[] {
  return MCP_TOOLS.filter((item) => canAccess(auth, item));
}

export function getAuthorizedToolByName(
  auth: AgentAuthContext,
  name: string,
): { tool: McpToolDefinition; allowed: boolean } | null {
  const tool = MCP_TOOLS.find((item) => item.name === name);
  return tool ? { tool, allowed: canAccess(auth, tool) } : null;
}

export function getAuthorizedResources(auth: AgentAuthContext) {
  return MCP_RESOURCES.filter((item) => canAccess(auth, item));
}

export function getAuthorizedResourceTemplates(auth: AgentAuthContext) {
  return MCP_RESOURCE_TEMPLATES.filter((item) => canAccess(auth, item));
}

export function getAuthorizedPrompts(auth: AgentAuthContext) {
  return MCP_PROMPTS.filter((prompt) =>
    prompt.requiredScopes.every((requiredScope) =>
      canAccess(auth, { requiredScope, minRole: prompt.minRole }),
    ),
  );
}

export function matchResourceUri(uri: string) {
  const [overview, seriesList, eventsList] = MCP_RESOURCES;
  if (uri === overview.uri)
    return {
      kind: "overview",
      requiredScope: null,
      minRole: overview.minRole,
    } as const;
  if (uri === seriesList.uri)
    return { kind: "series_list", ...access(seriesList) } as const;
  if (uri === eventsList.uri)
    return { kind: "events_list", ...access(eventsList) } as const;

  const [series, rundown, report, driver] = MCP_RESOURCE_TEMPLATES;
  const match =
    /^stewardsync:\/\/(series|events|reports|drivers)\/([\w-]+)(\/rundown)?$/.exec(
      uri,
    );
  if (!match || (match[1] === "events") !== Boolean(match[3])) return null;
  const id = match[2];
  switch (match[1]) {
    case "series":
      return { kind: "series", seriesId: id, ...access(series) } as const;
    case "events":
      return {
        kind: "event_rundown",
        eventId: id,
        ...access(rundown),
      } as const;
    case "reports":
      return { kind: "report", reportId: id, ...access(report) } as const;
    case "drivers":
      return { kind: "driver", driverId: id, ...access(driver) } as const;
    default:
      return null;
  }
}

function access({ requiredScope, minRole }: Access) {
  return { requiredScope, minRole };
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function validateToolArguments(
  tool: McpToolDefinition,
  args: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!isPlainObject(args))
    return { ok: false, error: "Arguments must be an object." };
  const schema = tool.inputSchema as {
    properties: Record<string, Field>;
    required?: string[];
  };
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(args, key))
      return { ok: false, error: "Missing required argument: " + key };
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key))
      return { ok: false, error: "Unknown argument: " + key };
    const field = schema.properties[key];
    if (typeof value !== field.type)
      return { ok: false, error: key + " must be a " + field.type };
    if (
      typeof value === "string" &&
      field.enum &&
      !field.enum.includes(value)
    ) {
      return {
        ok: false,
        error: key + " must be one of " + field.enum.join(", "),
      };
    }
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) ||
        (field.minimum !== undefined && value < field.minimum) ||
        (field.maximum !== undefined && value > field.maximum))
    ) {
      return { ok: false, error: key + " is outside the allowed range." };
    }
  }
  if (
    tool.name === "get_report_details" &&
    !args["id"] &&
    args["reportId"] === undefined
  ) {
    return { ok: false, error: "Provide id or reportId." };
  }
  return { ok: true, value: args };
}

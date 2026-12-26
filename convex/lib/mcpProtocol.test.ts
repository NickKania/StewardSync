import { beforeEach, expect, mock, test } from "bun:test";
import {
  handleMcpJsonRpcPayload,
  type McpExecutionBackend,
} from "./mcpProtocol";
import { matchResourceUri, type AgentAuthContext } from "./mcpTools";

const driver: AgentAuthContext = {
  tokenId: "token",
  tokenName: "Test",
  userId: "user",
  mode: "read_only",
  effectiveRole: "driver",
  scopes: ["read:reports"],
};
const staff: AgentAuthContext = {
  ...driver,
  effectiveRole: "steward",
  scopes: [
    "read:series",
    "read:events",
    "read:drivers",
    "read:reports",
    "read:reviews",
    "read:statistics",
    "read:race_ban_reviews",
    "read:users",
  ],
};
const executeTool = mock<McpExecutionBackend["executeTool"]>(async () => ({
  count: 3,
}));
const readResource = mock<McpExecutionBackend["readResource"]>(
  async (_, uri) => ({ uri, mimeType: "application/json", text: "{}" }),
);
beforeEach(() => {
  executeTool.mockClear();
  readResource.mockClear();
});

const send = (payload: unknown, auth = staff) =>
  handleMcpJsonRpcPayload(payload, auth, { executeTool, readResource });
const request = (method: string, params: unknown = {}) => ({
  jsonrpc: "2.0",
  id: 0,
  method,
  params,
});
const call = async (method: string, params: unknown = {}, auth = staff) =>
  (await send(request(method, params), auth)).body;
const tool = (name: string, args: unknown, auth = staff) =>
  call("tools/call", { name, arguments: args }, auth);
const error = (code: number) =>
  expect.objectContaining({ error: expect.objectContaining({ code }) });

for (const [requested, expected] of [
  ["2025-06-18", "2025-06-18"],
  ["2025-03-26", "2025-03-26"],
  ["2024-11-05", "2024-11-05"],
  ["unknown", "2025-06-18"],
]) {
  test("initialize negotiates " + requested, async () => {
    expect(
      await send(request("initialize", { protocolVersion: requested })),
    ).toMatchObject({
      protocolVersion: expected,
      status: 200,
      body: {
        result: {
          protocolVersion: expected,
          capabilities: { tools: {}, prompts: {}, resources: {} },
          serverInfo: { name: "stewardsync-mcp", version: "1.0.0" },
          instructions: expect.stringContaining("read-only"),
        },
      },
    });
  });
}

test("notifications produce no body, including notification-only batches", async () => {
  const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
  for (const payload of [
    initialized,
    [initialized, { ...initialized, method: "notifications/cancelled" }],
  ]) {
    expect(await send(payload)).toMatchObject({ status: 202, body: null });
  }
});

test("ping echoes zero id", async () => {
  expect(await call("ping")).toEqual({ jsonrpc: "2.0", id: 0, result: {} });
});

test("discovery enforces scope and role independently and hides internal permissions", async () => {
  const list = async (auth: AgentAuthContext) => {
    const body = (await call("tools/list", {}, auth)) as {
      result: { tools: { name: string }[] };
    };
    for (const item of body.result.tools) {
      expect(item).toMatchObject({
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        inputSchema: { type: "object", additionalProperties: false },
      });
      expect(item).not.toHaveProperty("requiredScope");
      expect(item).not.toHaveProperty("minRole");
    }
    return body.result.tools.map((item) => item.name);
  };
  expect(await list(driver)).toEqual([
    "get_connection_info",
    "list_reports",
    "get_report_details",
  ]);
  expect(await list({ ...staff, scopes: [] })).toEqual(["get_connection_info"]);
  expect(new Set(await list(staff)).size).toBe(17);
  const names = await list({ ...staff, effectiveRole: "driver" });
  expect(names).not.toContain("list_reviews");
  expect(names).not.toContain("get_event_rundown");
});

test("tools return text and structured data, wrapping arrays", async () => {
  expect(
    await tool("list_reports", { limit: 200, offset: 0 }, driver),
  ).toMatchObject({
    result: {
      isError: false,
      content: [{ type: "text", text: JSON.stringify({ count: 3 }, null, 2) }],
      structuredContent: { count: 3 },
    },
  });
  expect(executeTool).toHaveBeenCalledWith(driver, "list_reports", {
    limit: 200,
    offset: 0,
  });
  executeTool.mockResolvedValueOnce([1, 2]);
  expect(await call("tools/call", { name: "list_series" })).toMatchObject({
    result: { structuredContent: { data: [1, 2] } },
  });
});

test("unknown tools are protocol errors and denied tools are execution errors", async () => {
  for (const params of [{}, { name: "delete_report" }])
    expect(await call("tools/call", params)).toEqual(error(-32602));
  for (const auth of [
    { ...staff, scopes: [] },
    { ...staff, effectiveRole: "driver" as const },
  ]) {
    expect(await tool("list_reviews", {}, auth)).toMatchObject({
      result: {
        isError: true,
        content: [
          { text: expect.stringContaining("Insufficient permissions") },
        ],
      },
    });
  }
  expect(executeTool).not.toHaveBeenCalled();
});

test("invalid fields, types, enums, bounds and identifiers never reach the backend", async () => {
  const cases: [string, unknown][] = [
    ["get_event_details", {}],
    ["get_series_details", { seriesId: 42 }],
    ["get_report_details", {}],
    ["list_events", null],
    ["list_series", []],
    ["list_series", { activeOnly: 1 }],
    ["list_reports", { extra: true }],
    ["list_reports", { constructor: "test" }],
    ["list_reports", { status: "open" }],
    ["list_stewards", { role: "driver" }],
    ["list_reviews", { offset: -1 }],
    ["list_events", { limit: 0 }],
    ["list_events", { limit: 201 }],
    ["list_events", { limit: "10" }],
    ["list_events", { limit: NaN }],
  ];
  for (const [name, args] of cases) {
    expect(await tool(name, args)).toMatchObject({
      result: { isError: true, content: [{ type: "text" }] },
    });
  }
  expect(executeTool).not.toHaveBeenCalled();
  for (const args of [{ id: "abc" }, { reportId: 1 }]) {
    expect(await tool("get_report_details", args)).toMatchObject({
      result: { isError: false },
    });
  }
});

test("backend exceptions hide internal details", async () => {
  executeTool.mockRejectedValueOnce(new Error("private details"));
  const reply = await tool("list_events", {});
  expect(reply).toMatchObject({
    result: { isError: true, content: [{ type: "text" }] },
  });
  expect(JSON.stringify(reply)).not.toContain("private details");
  readResource.mockRejectedValueOnce(new Error("missing"));
  expect(
    await call("resources/read", { uri: "stewardsync://overview" }),
  ).toEqual(error(-32002));
});

test("resource discovery filters static and templated entries", async () => {
  expect(await call("resources/list", {}, driver)).toMatchObject({
    result: {
      resources: [
        { uri: "stewardsync://overview", mimeType: "application/json" },
      ],
    },
  });
  expect(await call("resources/templates/list", {}, driver)).toMatchObject({
    result: {
      resourceTemplates: [{ uriTemplate: "stewardsync://reports/{reportId}" }],
    },
  });
  expect(
    await call(
      "resources/templates/list",
      {},
      { ...staff, effectiveRole: "driver" },
    ),
  ).toMatchObject({
    result: {
      resourceTemplates: [
        { name: "Series details" },
        { name: "Report details" },
        { name: "Driver profile" },
      ],
    },
  });
});

test("all seven URI shapes match and read through the backend", async () => {
  for (const [path, expected] of [
    ["overview", { kind: "overview" }],
    ["series", { kind: "series_list" }],
    ["events", { kind: "events_list" }],
    ["series/s1", { kind: "series", seriesId: "s1" }],
    ["events/e1/rundown", { kind: "event_rundown", eventId: "e1" }],
    ["reports/42", { kind: "report", reportId: "42" }],
    ["drivers/d-1", { kind: "driver", driverId: "d-1" }],
  ] as const) {
    const uri = "stewardsync://" + path;
    expect(matchResourceUri(uri)).toMatchObject(expected);
    expect(await call("resources/read", { uri })).toMatchObject({
      result: { contents: [{ uri, text: "{}" }] },
    });
    expect(readResource).toHaveBeenCalledWith(staff, uri);
  }
});

test("invalid and unauthorized resources do not reach the backend", async () => {
  expect(await call("resources/read")).toEqual(error(-32602));
  for (const path of [
    "events/e",
    "drivers/",
    "series/a/rundown",
    "reports/a?x",
    "reports/a/b",
    "reports/%2F",
  ]) {
    expect(matchResourceUri("stewardsync://" + path)).toBeNull();
  }
  for (const path of ["series", "events/e/rundown", "drivers/d", "unknown"]) {
    expect(
      await call("resources/read", { uri: "stewardsync://" + path }, driver),
    ).toEqual(error(-32002));
  }
  expect(readResource).not.toHaveBeenCalled();
});

test("prompts require every scope, minimum role and valid arguments", async () => {
  expect(await call("prompts/list", {}, driver)).toMatchObject({
    result: { prompts: [] },
  });
  expect(
    await call("prompts/list", {}, { ...staff, effectiveRole: "driver" }),
  ).toMatchObject({
    result: { prompts: [{ name: "driver_incident_dossier" }] },
  });
  const name = "event_post_race_briefing";
  const params = { name, arguments: { eventId: "race-1" } };
  expect(await call("prompts/get", params)).toMatchObject({
    result: {
      messages: [
        {
          role: "user",
          content: { type: "text", text: expect.stringContaining("race-1") },
        },
      ],
    },
  });
  expect(
    await call("prompts/get", params, {
      ...staff,
      scopes: ["read:events", "read:statistics"],
    }),
  ).toEqual(error(-32602));
  expect(
    await call("prompts/get", { name: "review_queue_triage" }),
  ).toHaveProperty("result");
  for (const args of [
    {},
    { eventId: 1 },
    { eventId: "" },
    { eventId: "e", extra: true },
  ]) {
    expect(await call("prompts/get", { name, arguments: args })).toEqual(
      error(-32602),
    );
  }
  expect(await call("prompts/get", { name: "missing" })).toEqual(error(-32602));
});

test("invalid envelopes and unknown methods return JSON-RPC errors", async () => {
  for (const payload of [
    null,
    1,
    [],
    {},
    { method: "ping" },
    { ...request("ping"), id: false },
    { jsonrpc: "2.0", method: 42 },
  ]) {
    expect((await send(payload)).body).toEqual(error(-32600));
  }
  expect(await call("unknown")).toEqual(error(-32601));
  expect(await call("tools/call", null)).toEqual(error(-32602));
});

test("batch replies omit notifications and preserve ids and individual errors", async () => {
  const result = await send([
    request("ping"),
    { jsonrpc: "2.0", method: "notifications/initialized" },
    false,
    { ...request("missing"), id: "x" },
  ]);
  expect(result.body).toEqual([
    { jsonrpc: "2.0", id: 0, result: {} },
    error(-32600),
    {
      jsonrpc: "2.0",
      id: "x",
      error: { code: -32601, message: "Method not found" },
    },
  ]);
});

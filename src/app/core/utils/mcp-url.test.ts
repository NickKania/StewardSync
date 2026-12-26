import { expect, test } from "bun:test";
import {
  buildClaudeCodeCommand, buildStdioBridgeConfigSnippet,
  buildStreamableHttpConfigSnippet, deriveMcpEndpointUrl,
} from "./mcp-url";

const endpoint = "https://foo-bar-123.convex.site/mcp";
test.each([
  ["https://foo-bar-123.convex.cloud", endpoint],
  ["https://foo-bar-123.convex.cloud/", endpoint],
  ["https://foo-bar-123.convex.site", endpoint],
  [endpoint, endpoint],
  ["http://127.0.0.1:3210", "http://127.0.0.1:3211/mcp"],
  ["http://localhost:3210/mcp/", "http://localhost:3211/mcp"],
  ["http://localhost:3210", "http://localhost:3211/mcp"],
  ["https://custom.example/api/", "https://custom.example/api/mcp"],
  ["https://custom.example:3210/mcp", "https://custom.example:3210/mcp"],
])("derives the endpoint for %s", (input, expected) => {
  expect(deriveMcpEndpointUrl(input)).toBe(expected);
});

for (const token of [undefined, "ss_mcp_abc123"]) {
  const value = token ?? "<token>";
  test("client configurations with " + value, () => {
    expect(JSON.parse(buildStreamableHttpConfigSnippet(endpoint, token))).toEqual({
      mcpServers: { stewardsync: { type: "http", url: endpoint, headers: { Authorization: "Bearer " + value } } },
    });
    expect(buildClaudeCodeCommand(endpoint, token)).toBe(
      `claude mcp add --transport http stewardsync ${endpoint} --header "Authorization: Bearer ${value}"`,
    );
    expect(JSON.parse(buildStdioBridgeConfigSnippet(endpoint, token))).toEqual({
      mcpServers: { stewardsync: {
        command: "bun", args: ["run", "mcp:stdio"],
        env: { STEWARDSYNC_MCP_URL: endpoint, STEWARDSYNC_MCP_TOKEN: value },
      } },
    });
  });
}

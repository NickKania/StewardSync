export function deriveMcpEndpointUrl(convexUrl: string): string {
  const base = convexUrl.trim().replace(/\/+$/, "");
  try {
    const url = new URL(base);
    if (url.hostname.endsWith(".convex.cloud")) {
      url.hostname = url.hostname.replace(/\.cloud$/, ".site");
    } else if (["127.0.0.1", "localhost"].includes(url.hostname) && url.port === "3210") {
      url.port = "3211";
    }
    url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/mcp$/, "") + "/mcp";
    return url.toString();
  } catch {
    return base.endsWith("/mcp") ? base : base + "/mcp";
  }
}

function config(server: object): string {
  return JSON.stringify({ mcpServers: { stewardsync: server } }, null, 2);
}

export function buildStreamableHttpConfigSnippet(mcpUrl: string, token = "<token>"): string {
  return config({ type: "http", url: mcpUrl, headers: { Authorization: "Bearer " + token } });
}

export function buildClaudeCodeCommand(mcpUrl: string, token = "<token>"): string {
  const quote = (value: string) => '"' + value.replace(/["\\$`]/g, "\\$&") + '"';
  const url = /^[\w.:/-]+$/.test(mcpUrl) ? mcpUrl : quote(mcpUrl);
  return "claude mcp add --transport http stewardsync " + url + " --header " + quote("Authorization: Bearer " + token);
}

export function buildStdioBridgeConfigSnippet(mcpUrl: string, token = "<token>"): string {
  return config({
    command: "bun",
    args: ["run", "mcp:stdio"],
    env: { STEWARDSYNC_MCP_URL: mcpUrl, STEWARDSYNC_MCP_TOKEN: token },
  });
}

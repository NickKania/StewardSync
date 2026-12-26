# StewardSync MCP server

Phase 1 gives Model Context Protocol (MCP) clients read-only access to racing series, events, drivers, incident reports, steward reviews, race ban reviews and statistics. An agent can summarize a race or prepare a review queue. It cannot file reports, submit reviews, change penalties, finalize rulings or manage accounts. Write scopes are reserved for a future Phase 2.

## Choose an endpoint

| Deployment | Streamable HTTP URL |
| --- | --- |
| Convex Cloud | `https://<deployment>.convex.site/mcp` |
| Local Convex Docker | `http://127.0.0.1:3211/mcp` |

For Cloud, replace the `.convex.cloud` suffix on the Convex deployment URL with `.convex.site` and append `/mcp`. Use HTTPS for remote deployments. Loopback refers to the machine running the client or bridge.

Convex handles MCP JSON-RPC messages at `POST /mcp`. The separate `GET /mcp/health` endpoint checks availability. A successful health check alone does not establish token access.

## Create and manage an agent connection

1. Sign in with an account allowed to access **Agent Connections** (`/agent-connections`). By default this includes **Head Stewards**, **Event Managers**, and **League Managers**; League Managers can configure allowed roles and individual user exceptions directly from the **Access Controls** card on `/agent-connections`.
2. Create a token with a recognizable name for each client. Choose the lowest role ceiling and smallest set of read scopes needed. New tokens default to 90 days. Every token expires within 365 days of creation, including older tokens issued without an expiration date. Use the shortest lifetime that fits the client.
3. Copy the `ss_mcp_` token during the one-time reveal. Save it in a secret manager. If you lose it, create a replacement and revoke the old token.
4. Connect the client and inspect `get_connection_info` and `tools/list` to verify access. Return to Agent Connections to check usage, expiration and revocation status. **Revoke My Tokens** is an emergency control that immediately revokes every MCP token owned by the signed-in account.

The client sends `Authorization: Bearer <token>` on each MCP request. The `agentTokens` table stores a hash for lookup and a short identifying prefix. The full secret cannot be recovered from the table.

## Connect a client

### Claude Code

Replace the placeholders locally. Prefer injecting the token through your shell's secret manager to keep its literal value out of history.

```sh
claude mcp add --transport http stewardsync <url> --header "Authorization: Bearer <token>"
```

### Native Streamable HTTP

Use these connection values for Cursor, Codex, VS Code or Antigravity. This generic JSON example shows the server entry. Adapt the wrapper, transport field and secret reference to your client's configuration format. For a client with a bearer-token environment variable setting, select `STEWARDSYNC_MCP_TOKEN` there instead of storing an authorization header.

```json
{
  "mcpServers": {
    "stewardsync": {
      "type": "http",
      "url": "https://<deployment>.convex.site/mcp",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
```

### Local stdio bridge

For a client that launches a process, install Bun and run the bridge from the StewardSync repository. Supply the token through the client environment or a secret manager. The bridge requires HTTPS for remote endpoints and permits HTTP only for loopback URLs such as `127.0.0.1`.

```sh
export STEWARDSYNC_MCP_URL='http://127.0.0.1:3211/mcp'
# Inject STEWARDSYNC_MCP_TOKEN into this environment before starting.
bun run mcp:stdio
```

For a client running in another directory, use command `bun` and arguments `["run", "/absolute/path/to/StewardSync/scripts/mcp-stdio.ts"]`. Pass the same environment variables to the child process.

| Variable | Meaning |
| --- | --- |
| `STEWARDSYNC_MCP_URL` | Required full endpoint URL. Overridden by `--url`. |
| `STEWARDSYNC_MCP_TOKEN` | Required raw token without the Bearer prefix. Overridden by `--token`. Prefer the environment to avoid exposing secrets in process arguments. |
| `STEWARDSYNC_MCP_TIMEOUT_MS` | Positive integer timeout per request in milliseconds. Defaults to `30000`. |

The bridge forwards one newline-delimited JSON-RPC message per POST and expects JSON responses. It reserves stdout for single-line response frames and writes diagnostics to stderr. Notifications, HTTP 202/204 acknowledgments and empty successful responses produce no frame.

### Verify with curl

Set the URL and token as above. Run these commands in the same shell. Check the negotiated protocol version and server capabilities, then inspect the filtered list of tools and input schemas.

```sh
curl -sS "$STEWARDSYNC_MCP_URL/health"

mcp_post() {
  curl -sS "$STEWARDSYNC_MCP_URL" \
    -H "Authorization: Bearer $STEWARDSYNC_MCP_TOKEN" \
    -H 'Content-Type: application/json' \
    -H 'Accept: application/json' \
    -H 'MCP-Protocol-Version: 2025-06-18' \
    --data-binary "$1"
  printf '\n'
}

mcp_post '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'
mcp_post '{"jsonrpc":"2.0","method":"notifications/initialized"}'
mcp_post '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
mcp_post '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_connection_info","arguments":{}}}'
```

## Authorization and scope matrix

The server recalculates the effective role on each request as `min(token.roleScope, user.currentRole)`. A downgrade takes effect on subsequent requests. A promotion cannot raise access above the token ceiling. For example, a steward token loses review access if its owner becomes a driver.

A check mark means the effective role is eligible for the scope. The token must also explicitly grant it. Individual tools may impose additional restrictions, and record visibility still applies. Granting reports access to a driver does not grant access to every incident in the league.

| Scope | Driver | Steward | Head steward | Event manager | League manager |
| --- | :---: | :---: | :---: | :---: | :---: |
| `read:series` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `read:events` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `read:drivers` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `read:reports` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `read:reviews` | — | ✓ | ✓ | ✓ | ✓ |
| `read:statistics` | — | ✓ | ✓ | ✓ | ✓ |
| `read:race_ban_reviews` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `read:users` | — | ✓ | ✓ | ✓ | ✓ |

## Phase 1 catalog

### Tools

Use `tools/list` to discover the tools available to this connection. Pass the tool name and an arguments object matching its returned input schema to `tools/call`.

| Tool | Scope | Minimum role | Purpose |
| --- | --- | --- | --- |
| `get_connection_info` | Authenticated | driver | Inspect the connection's effective role and access. |
| `list_series` | `read:series` | driver | Find racing series and their IDs. |
| `get_series_details` | `read:series` | driver | Inspect one series. |
| `list_events` | `read:events` | driver | Browse the event schedule. |
| `get_event_details` | `read:events` | driver | Inspect an event and its races. |
| `list_drivers` | `read:drivers` | driver | Find drivers and their IDs. |
| `get_driver_profile` | `read:drivers` | driver | Read a driver's profile. |
| `list_reports` | `read:reports` | driver | Find visible incident reports. |
| `get_report_details` | `read:reports` | driver | Inspect one incident report. |
| `get_report_queue_summary` | `read:reports` | steward | Summarize the report queue. |
| `list_reviews` | `read:reviews` | steward | Read visible steward assessments. |
| `get_review_statistics` | `read:reviews` | steward | Inspect aggregate review activity. |
| `get_event_rundown` | `read:statistics` | steward | Summarize an event's incidents and outcomes. |
| `get_event_time_penalties` | `read:statistics` | steward | Inspect time penalties for an event. |
| `get_series_standings_penalties` | `read:statistics` | steward | Inspect penalties affecting series standings. |
| `list_race_ban_reviews` | `read:race_ban_reviews` | driver | Find visible race ban reviews. |
| `list_stewards` | `read:users` | steward | Look up stewards. |

Drivers can search only their linked drivers and see reports they filed and finalized reports involving their linked drivers. Report details include reviews only for staff with `read:reviews`. Race ban reviews are limited to linked drivers below the head steward role.

### Resources

Discover fixed URIs with `resources/list` and templates with `resources/templates/list`. Replace each braced parameter with an ID from the corresponding list tool before calling `resources/read`.

| URI | Content |
| --- | --- |
| `stewardsync://overview` | StewardSync overview |
| `stewardsync://series` | Series directory |
| `stewardsync://events` | Event directory |
| `stewardsync://series/{seriesId}` | Series details |
| `stewardsync://events/{eventId}/rundown` | Event rundown |
| `stewardsync://reports/{reportId}` | Incident report |
| `stewardsync://drivers/{driverId}` | Driver profile |

### Prompts

Discover arguments with `prompts/list` and request a prompt with `prompts/get`. Generated briefings are drafts for human review.

| Prompt | Use |
| --- | --- |
| `event_post_race_briefing` | Prepare a post-race incident and penalty summary. |
| `driver_incident_dossier` | Organize visible incidents involving a driver. |
| `review_queue_triage` | Identify reports needing steward attention. |

## Security and troubleshooting

- Never commit tokens or include them in screenshots, diagnostic logs or shared client settings. Revoke exposed tokens immediately and replace them in each affected client.
- For HTTP 401, check the deployment, Bearer header, expiration and revocation. For HTTP 403 or a missing tool, check the granted scopes and effective role, then refresh discovery.
- If the bridge reports a timeout, check the health URL from the bridge host. For a parse error, send one complete JSON object per line.
- Read-only access can still expose sensitive incident data. Use a trusted client, limit retention and treat report text as untrusted data. Revocation stops future access but cannot erase data already shared with a client.

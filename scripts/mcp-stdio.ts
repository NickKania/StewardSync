#!/usr/bin/env bun

interface StdioConfig {
  url: string;
  token: string;
  timeoutMs: number;
}

type Post = (url: string, options: RequestInit) => Promise<Response>;
type Write = (text: string) => void;
type RpcId = string | number | null;

export function parseStdioConfig(
  env: Record<string, string | undefined>,
  args: readonly string[] = [],
): StdioConfig {
  let url = env.STEWARDSYNC_MCP_URL;
  let token = env.STEWARDSYNC_MCP_TOKEN;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag !== '--url' && flag !== '--token') throw new Error('Expected --url or --token');
    const value = args[++i];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`);
    if (flag === '--url') url = value;
    else token = value;
  }

  url = url?.trim();
  token = token?.trim();
  if (!url) throw new Error('STEWARDSYNC_MCP_URL or --url is required');
  if (!token) throw new Error('STEWARDSYNC_MCP_TOKEN or --token is required');
  const endpoint = URL.canParse(url) ? new URL(url) : null;
  const loopback = endpoint?.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname.toLowerCase());
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) ||
      (endpoint.protocol === 'http:' && !loopback) ||
      endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error('Invalid MCP URL. Use HTTPS for remote endpoints. HTTP is allowed only for loopback.');
  }
  const timeoutMs = Number(env.STEWARDSYNC_MCP_TIMEOUT_MS ?? 30_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new Error('STEWARDSYNC_MCP_TIMEOUT_MS must be an integer between 1 and 2147483647');
  }
  return { url, token, timeoutMs };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is RpcId {
  return value === null || typeof value === 'string' || typeof value === 'number';
}

function rpcError(id: RpcId, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function isRpcResponse(value: unknown): value is Record<string, unknown> {
  if (!isObject(value) || value.jsonrpc !== '2.0' || !isId(value.id)) return false;
  if ('result' in value) return !('error' in value);
  return isObject(value.error) && Number.isInteger(value.error.code) &&
    typeof value.error.message === 'string';
}

export async function forwardMcpMessage(
  message: unknown,
  config: StdioConfig,
  post: Post = fetch,
  diagnostic: Write = console.error,
) {
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      ('id' in message && !isId(message.id))) {
    return rpcError(null, -32600, 'Invalid Request');
  }
  const id = message.id;
  const signal = AbortSignal.timeout(config.timeoutMs);
  let response: Response;
  let body: string;
  try {
    response = await post(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${config.token}`,
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify(message),
      redirect: 'error',
      signal,
    });
    body = await response.text();
  } catch {
    if (!isId(id)) return;
    // Fetch errors may contain sensitive request details.
    const reason = signal.aborted ? 'MCP request timed out' : 'MCP network request failed';
    diagnostic(reason);
    return rpcError(id, -32000, reason);
  }

  if (!isId(id) || response.status === 202 || response.status === 204) return;
  if (response.ok && !body.trim()) return;
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    // A proxy can return HTML or plain text. Never copy it to stdout.
  }
  if (isRpcResponse(payload) && (response.ok || 'error' in payload)) return payload;
  if (response.ok) return rpcError(id, -32000, 'Invalid MCP response');
  const reason = response.status === 401 ? 'Authentication failed'
    : response.status === 403 ? 'Access denied' : 'MCP request failed';
  return rpcError(id, -32000, `${reason} (HTTP ${response.status})`);
}

export function createStdioLineHandler(
  config: StdioConfig,
  write: Write,
  post: Post = fetch,
  diagnostic: Write = console.error,
) {
  let pending = '';
  return async (chunk: string) => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        write(JSON.stringify(rpcError(null, -32700, 'Parse error')) + '\n');
        continue;
      }
      const response = await forwardMcpMessage(message, config, post, diagnostic);
      if (response) write(JSON.stringify(response) + '\n');
    }
  };
}

async function main() {
  const config = parseStdioConfig(process.env, Bun.argv.slice(2));
  const handle = createStdioLineHandler(config, line => process.stdout.write(line));
  const decoder = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) {
    await handle(decoder.decode(chunk, { stream: true }));
  }
  await handle(decoder.decode() + '\n');
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'MCP bridge failed');
    process.exitCode = 1;
  });
}

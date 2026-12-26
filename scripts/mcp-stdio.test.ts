import { describe, expect, test } from 'bun:test';

import { createStdioLineHandler, parseStdioConfig } from './mcp-stdio';

const env = {
  STEWARDSYNC_MCP_URL: 'http://127.0.0.1:3211/mcp',
  STEWARDSYNC_MCP_TOKEN: 'ss_mcp_example',
};
const config = parseStdioConfig(env);
const request = { jsonrpc: '2.0', id: 0, method: 'tools/list' };
const notification = { jsonrpc: '2.0', method: 'notifications/initialized' };
const frame = (value: unknown) => JSON.stringify(value) + '\n';

function bridge(post: Parameters<typeof createStdioLineHandler>[2], timeoutMs = 30000) {
  const output: string[] = [];
  const errors: string[] = [];
  const handle = createStdioLineHandler(
    { ...config, timeoutMs }, line => output.push(line), post, line => errors.push(line),
  );
  return { handle, output, errors };
}

describe('configuration', () => {
  test('reads environment and applies overrides', () => {
    expect(config).toEqual({ url: env.STEWARDSYNC_MCP_URL, token: env.STEWARDSYNC_MCP_TOKEN, timeoutMs: 30000 });
    expect(parseStdioConfig({ ...env, STEWARDSYNC_MCP_TIMEOUT_MS: '1500' },
      ['--token', 'override', '--url', 'https://test.convex.site/mcp'])).toEqual({
      url: 'https://test.convex.site/mcp', token: 'override', timeoutMs: 1500,
    });
  });

  test('requires both credentials and endpoint', () => {
    expect(() => parseStdioConfig({})).toThrow('STEWARDSYNC_MCP_URL');
    expect(() => parseStdioConfig({ ...env, STEWARDSYNC_MCP_TOKEN: ' ' })).toThrow('STEWARDSYNC_MCP_TOKEN');
    expect(() => parseStdioConfig(env, ['--token'])).toThrow('Missing value');
    expect(() => parseStdioConfig(env, ['--unknown'])).toThrow();
  });

  test('rejects malformed or non-HTTP URLs and invalid timeouts', () => {
    for (const url of ['invalid', 'file:///tmp/mcp', 'http://example.org/mcp', 'https://user:pass@example.org/mcp']) {
      expect(() => parseStdioConfig(env, ['--url', url])).toThrow('Invalid MCP URL');
    }
    for (const timeout of ['-1', '0', '1.5', 'NaN', '2147483648']) {
      expect(() => parseStdioConfig({ ...env, STEWARDSYNC_MCP_TIMEOUT_MS: timeout })).toThrow('TIMEOUT');
    }
  });
});

test('POSTs authenticated JSON and compacts multiline responses', async () => {
  const result = { jsonrpc: '2.0', id: 0, result: { tools: [] } };
  const { handle, output, errors } = bridge(async (url, options) => {
    expect(url).toBe(config.url);
    expect(options.method).toBe('POST');
    expect(options.headers).toEqual({
      Authorization: 'Bearer ss_mcp_example',
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'MCP-Protocol-Version': '2025-06-18',
    });
    expect(JSON.parse(String(options.body))).toEqual(request);
    return new Response(JSON.stringify(result, null, 2));
  });
  await handle(frame(request));
  expect(output).toEqual([frame(result)]);
  expect(errors).toEqual([]);
});

test('posts notifications and suppresses acknowledgments and empty successes', async () => {
  const seen: unknown[] = [];
  for (const status of [202, 204, 200]) {
    const { handle, output } = bridge(async (_, options) => {
      seen.push(JSON.parse(String(options.body)));
      return new Response(status === 202 ? 'accepted' : null, { status });
    });
    await handle(frame(notification) + frame(request));
    expect(output).toEqual([]);
  }
  expect(seen).toEqual([notification, request, notification, request, notification, request]);
});

test('passes through structured 401 errors', async () => {
  const error = { jsonrpc: '2.0', id: 0, error: { code: -32001, message: 'Expired' } };
  const { handle, output } = bridge(async () => Response.json(error, { status: 401 }));
  await handle(frame(request) + frame(notification));
  expect(output).toEqual([frame(error)]);
});

test('synthesizes errors with the original string ID and suppresses notification failures', async () => {
  for (const status of [401, 403, 502]) {
    const { handle, output } = bridge(async () => new Response(status === 401 ? null : '<html>', { status }));
    await handle(frame({ ...request, id: 'a' }) + frame(notification));
    expect(output).toHaveLength(1);
    expect(JSON.parse(output[0])).toEqual({
      jsonrpc: '2.0', id: 'a', error: { code: -32000, message: expect.stringContaining(`HTTP ${status}`) },
    });
    if (status === 401) expect(output[0]).toContain('Authentication failed');
  }
});

test('handles blank lines, malformed input, partial chunks and multiple frames in order', async () => {
  const { handle, output } = bridge(async (_, options) => {
    const { id } = JSON.parse(String(options.body));
    return Response.json({ jsonrpc: '2.0', id, result: {} });
  });
  const first = frame(request);
  await handle(' \r\n\n' + first.slice(0, 7));
  expect(output).toEqual([]);
  await handle(first.slice(7) + 'bad json\r\n' + frame({ ...request, id: 2 }));
  expect(output).toEqual([
    frame({ jsonrpc: '2.0', id: 0, result: {} }),
    frame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }),
    frame({ jsonrpc: '2.0', id: 2, result: {} }),
  ]);
});

test('network errors preserve ID zero, hide sensitive details and stay silent for notifications', async () => {
  const { handle, output, errors } = bridge(async () => { throw new Error(config.token); });
  await handle(frame(notification));
  expect(errors).toEqual([]);
  await handle(frame(request));
  expect(output).toHaveLength(1);
  expect(JSON.parse(output[0])).toMatchObject({ jsonrpc: '2.0', id: 0, error: { code: -32000 } });
  expect(errors).toHaveLength(1);
  expect([...errors, ...output].join('')).not.toContain(config.token);
});

test('aborts timed-out requests and logs a diagnostic', async () => {
  const { handle, output, errors } = bridge(async (_, options) => {
    await Bun.sleep(20);
    options.signal?.throwIfAborted();
    return Response.json({});
  }, 1);
  await handle(frame(request));
  expect(errors[0]).toContain('timed out');
  expect(JSON.parse(output[0])).toMatchObject({ id: 0, error: { code: -32000 } });
});

import { expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { POST } from "../api/session";

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  return async () => {
    const previous = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(vars)) {
      previous.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      await fn();
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };
}

it("relays only the browser session cookie and refuses cross-origin requests", withEnv(
  { CONVEX_SITE_URL: "https://backend.example" },
  async () => {
    const device = "__Host-ss-device=" + "ab".repeat(32);
    const upstream = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, {
      status: 204, headers: { "Set-Cookie": "__Host-ss-device=; Secure; HttpOnly; Path=/; Max-Age=0" },
    }));
    try {
      const request = (origin: string, extraHeaders: Record<string, string> = {}) =>
        new Request("https://app.example/api/session", {
          method: "POST",
          headers: {
            Origin: origin,
            "X-StewardSync": "session",
            "Content-Type": "application/json",
            Cookie: "other=private; " + device,
            Authorization: "Bearer unrelated",
            ...extraHeaders,
          },
          body: JSON.stringify({ operation: "logout" }),
        });
      expect((await POST(request("https://other.example"))).status).toBe(403);
      expect((await POST(request("https://app.example", { "Sec-Fetch-Site": "cross-site" }))).status).toBe(403);
      expect(upstream).not.toHaveBeenCalled();

      const response = await POST(request("https://app.example", { "Sec-Fetch-Site": "same-origin" }));
      expect(response.status).toBe(204);
      expect(response.headers.get("Set-Cookie")).toContain("Max-Age=0");
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      expect(response.headers.get("Vary")).toBe("Cookie");
      const [url, init] = upstream.mock.calls[0];
      expect(String(url)).toBe("https://backend.example/api/session");
      expect(new Headers(init?.headers).get("Cookie")).toBe(device);
      expect(new Headers(init?.headers).has("Authorization")).toBeFalse();
    } finally {
      upstream.mockRestore();
    }
  },
));

it("matches HTTPS browser origins behind Vercel's HTTP serverless proxy and accepts charset content types", withEnv(
  { CONVEX_SITE_URL: undefined, PUBLIC_CONVEX_URL: "https://example-123.convex.cloud" },
  async () => {
    const payload = { sessionToken: "ss_sess_v2.abc", userId: "u1", sessionId: "s1", expiresAt: 100, deviceExpiresAt: 200 };
    const upstream = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(payload, {
      status: 200,
      headers: { "Set-Cookie": `__Host-ss-device=${"cd".repeat(32)}; Path=/; Secure; HttpOnly; SameSite=Strict` },
    }));
    try {
      // @edge-runtime/node-utils constructs http://<host>/api/session when Host omits :443.
      const request = new Request("http://steward-sync.vercel.app/api/session", {
        method: "POST",
        headers: {
          Origin: "https://steward-sync.vercel.app",
          "x-forwarded-proto": "https",
          "Sec-Fetch-Site": "same-origin",
          "X-StewardSync": "session",
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({ operation: "login", discordAccessToken: "tok" }),
      });
      const response = await POST(request);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/json");
      expect(response.headers.get("Set-Cookie")).toContain("__Host-ss-device=");
      expect(await response.json()).toEqual(payload);
      expect(String(upstream.mock.calls[0][0])).toBe("https://example-123.convex.site/api/session");

      // Forged origin must still fail even when x-forwarded-proto is https.
      const crossOrigin = new Request("http://steward-sync.vercel.app/api/session", {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "x-forwarded-proto": "https",
          "X-StewardSync": "session",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ operation: "refresh" }),
      });
      expect((await POST(crossOrigin)).status).toBe(403);
    } finally {
      upstream.mockRestore();
    }
  },
));

it("returns 503 when upstream fetch fails", withEnv(
  { CONVEX_SITE_URL: "https://backend.example" },
  async () => {
    const upstream = spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    try {
      const request = new Request("https://app.example/api/session", {
        method: "POST",
        headers: {
          Origin: "https://app.example",
          "X-StewardSync": "session",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ operation: "refresh" }),
      });
      const response = await POST(request);
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
    } finally {
      upstream.mockRestore();
    }
  },
));

it("compiles api/session.ts as CommonJS loadable by Node without package.json type=module", async () => {
  const entry = resolve(import.meta.dir, "../api/session.ts");
  const configPath = ts.findConfigFile(entry, ts.sys.fileExists);
  expect(configPath).toBe(resolve(import.meta.dir, "../api/tsconfig.json"));

  const raw = ts.readConfigFile(configPath!, ts.sys.readFile);
  expect(raw.error).toBeUndefined();
  const parsed = ts.parseJsonConfigFileContent(raw.config, ts.sys, resolve(import.meta.dir, "../api"));
  const transpiled = ts.transpileModule(readFileSync(entry, "utf8"), {
    fileName: entry,
    compilerOptions: parsed.options,
  });
  expect(transpiled.outputText).not.toMatch(/^\s*export\s/m);

  const dir = mkdtempSync(join(tmpdir(), "ss-api-session-"));
  try {
    const compiledFile = join(dir, "session.js");
    writeFileSync(compiledFile, transpiled.outputText);
    // Match @vercel/node serverless-handler.mts dynamic import + default unwrapping.
    let mod: Record<string, unknown> = await import(pathToFileURL(compiledFile).href);
    for (let i = 0; i < 5; i++) {
      if (mod["default"] && typeof mod["default"] === "object") {
        mod = mod["default"] as Record<string, unknown>;
      }
    }
    expect(typeof mod["POST"]).toBe("function");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

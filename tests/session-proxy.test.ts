import { expect, it, spyOn } from "bun:test";
import { POST } from "../api/session";

it("relays only the browser session cookie and refuses cross-origin requests", async () => {
  const oldSite = process.env["CONVEX_SITE_URL"];
  process.env["CONVEX_SITE_URL"] = "https://backend.example";
  const device = "__Host-ss-device=" + "ab".repeat(32);
  const upstream = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, {
    status: 204, headers: { "Set-Cookie": "__Host-ss-device=; Secure; HttpOnly; Path=/; Max-Age=0" },
  }));
  try {
    const request = (origin: string) => new Request("https://app.example/api/session", {
      method: "POST",
      headers: { Origin: origin, "X-StewardSync": "session", "Content-Type": "application/json",
        Cookie: "other=private; " + device, Authorization: "Bearer unrelated" },
      body: JSON.stringify({ operation: "logout" }),
    });
    expect((await POST(request("https://other.example"))).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
    const response = await POST(request("https://app.example"));
    expect(response.status).toBe(204);
    expect(response.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const [url, init] = upstream.mock.calls[0];
    expect(String(url)).toBe("https://backend.example/api/session");
    expect(new Headers(init?.headers).get("Cookie")).toBe(device);
    expect(new Headers(init?.headers).has("Authorization")).toBeFalse();
  } finally {
    upstream.mockRestore();
    if (oldSite === undefined) delete process.env["CONVEX_SITE_URL"];
    else process.env["CONVEX_SITE_URL"] = oldSite;
  }
});

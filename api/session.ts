// Same-origin relay for the Convex HTTP action. Only forward the session cookie,
// never Vercel's deployment protection cookie or other application credentials.
export async function POST(request: Request): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  if (request.headers.get("Origin") !== new URL(request.url).origin ||
      request.headers.get("X-StewardSync") !== "session" ||
      request.headers.get("Content-Type") !== "application/json") {
    return new Response(null, { status: 403, headers });
  }
  const cloud = process.env["PUBLIC_CONVEX_URL"] ?? "";
  const target = process.env["CONVEX_SITE_URL"] ||
    (/^https:\/\/[a-z0-9-]+\.convex\.cloud\/?$/.test(cloud) ? cloud.replace(".convex.cloud", ".convex.site") : "");
  if (!target.startsWith("https://")) return new Response(null, { status: 503, headers });
  const body = await request.text();
  if (body.length > 4096) return new Response(null, { status: 413, headers });
  const cookie = request.headers.get("Cookie")?.split(";").map(c => c.trim())
    .find(c => /^__Host-ss-device=[a-f0-9]{64}$/.test(c));
  const upstream = await fetch(new URL("/api/session", target), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/json", "X-StewardSync": "session", ...(cookie ? { Cookie: cookie } : {}) },
    body,
  });
  const setCookie = upstream.headers.get("Set-Cookie");
  if (setCookie?.startsWith("__Host-ss-device=")) headers.set("Set-Cookie", setCookie);
  headers.set("Content-Type", "application/json");
  return new Response(upstream.ok ? upstream.body : null, { status: upstream.status, headers });
}

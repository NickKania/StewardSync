// Same-origin relay for the Convex HTTP action. Only forward the session cookie,
// never Vercel's deployment protection cookie or other application credentials.
function expectedOrigin(request: Request): string {
  const url = new URL(request.url);
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const protocol = forwardedProto === "https" ? "https:" : url.protocol;
  return `${protocol}//${url.host}`;
}

export async function POST(request: Request): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "private, no-store", "Vary": "Cookie" });
  const contentType = request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  const site = request.headers.get("Sec-Fetch-Site");
  if (request.headers.get("Origin") !== expectedOrigin(request) ||
      (site && site !== "same-origin") ||
      request.headers.get("X-StewardSync") !== "session" ||
      contentType !== "application/json") {
    return new Response(null, { status: 403, headers });
  }
  const cloud = (process.env["PUBLIC_CONVEX_URL"] ?? "").trim();
  const target = (process.env["CONVEX_SITE_URL"] ?? "").trim() ||
    (/^https:\/\/[a-z0-9-]+\.convex\.cloud\/?$/.test(cloud) ? cloud.replace(".convex.cloud", ".convex.site") : "");
  if (!target.startsWith("https://")) return new Response(null, { status: 503, headers });
  const body = await request.text();
  if (body.length > 4096) return new Response(null, { status: 413, headers });
  const cookie = request.headers.get("Cookie")?.split(";").map(c => c.trim())
    .find(c => /^__Host-ss-device=[a-f0-9]{64}$/.test(c));
  let upstream: Response;
  let responseBody: string | null = null;
  try {
    upstream = await fetch(new URL("/api/session", target), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/json", "X-StewardSync": "session", ...(cookie ? { Cookie: cookie } : {}) },
      body,
    });
    if (upstream.ok && upstream.status !== 204) {
      responseBody = await upstream.text();
    } else {
      void upstream.body?.cancel().catch(() => undefined);
    }
  } catch {
    return new Response(null, { status: 503, headers });
  }
  const setCookie = upstream.headers.get("Set-Cookie");
  if (setCookie?.startsWith("__Host-ss-device=")) headers.set("Set-Cookie", setCookie);
  if (!upstream.ok || upstream.status === 204) {
    return new Response(null, { status: upstream.status, headers });
  }
  headers.set("Content-Type", "application/json");
  return new Response(responseBody, { status: upstream.status, headers });
}

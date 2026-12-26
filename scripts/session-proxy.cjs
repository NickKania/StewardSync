// Angular's local server proxies the same route as the deployed Vercel function.
const fs = require("node:fs");
const path = require("node:path");
const file = path.resolve(__dirname, "../src/runtime-config.js");
const runtime = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const cloud = /convexUrl:\s*['"]([^'"]+)['"]/.exec(runtime)?.[1] || process.env.PUBLIC_CONVEX_URL || "http://127.0.0.1:3210";
const site = new URL(cloud);
if (site.hostname.endsWith(".convex.cloud")) site.hostname = site.hostname.replace(/\.cloud$/, ".site");
else if (["127.0.0.1", "localhost", "[::1]"].includes(site.hostname)) site.port = String(Number(site.port) + 1);
else if (!process.env.CONVEX_SITE_URL) throw new Error("Set CONVEX_SITE_URL for your Convex HTTP actions");
module.exports = {
  "^/api/session$": {
    target: process.env.CONVEX_SITE_URL || site.origin,
    changeOrigin: true,
    configure(proxy) {
      proxy.on("proxyReq", (out, req) => {
        const cookie = req.headers.cookie?.split(";").map(c => c.trim()).find(c => /^__Host-ss-device=[a-f0-9]{64}$/.test(c));
        out.removeHeader("cookie");
        out.removeHeader("authorization");
        if (cookie) out.setHeader("cookie", cookie);
      });
    },
  },
};

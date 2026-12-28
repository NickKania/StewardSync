import { getFunctionName } from "convex/server";
import { handleSessionRequest } from "./lib/sessionHttp";
import { IDLE_TTL } from "./lib/browserSession";
import { updateRole, revokeUserSessions } from "./users";
import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import { createDiscordSession, getSessionUser, issueSession, resolveUserSession, revokeSession, useDevice, listSessions, revokeOtherSession, revokeAllSessions } from "./auth";
import { requireCorrectionActor } from "./lib/discordAuth";
import { hashToken, isSessionActive, USER_SESSION_TTL_MS } from "./lib/userSessions";

type Row = Record<string, unknown>;
function fixture() {
  const rows = new Map<string, Row>();
  const scheduled: unknown[][] = [];
  let serial = 0;
  const db = {
    insert: async (table: string, data: Row) => {
      const id = table + ++serial;
      rows.set(id, { ...data, _id: id, table });
      return id;
    },
    normalizeId: (table: string, id: string) => rows.get(id)?.table === table ? id : null,
    delete: async (id: string) => rows.delete(id),
    patch: async (id: string, data: Row) => Object.assign(rows.get(id)!, data),
    get: async (id: string) => rows.get(id) ?? null,
    query: (table: string) => ({
      withIndex: (_name: string, filter: (q: unknown) => void) => {
        let matches = [...rows.values()].filter(row => row.table === table);
        filter({ eq: (key: string, value: unknown) => {
          matches = matches.filter(row => row[key] === value);
        } });
        return { collect: async () => matches, first: async () => matches[0], unique: async () => matches[0] };
      },
    }),
  };
  const ctx = { db, scheduler: { runAt: async (...args: unknown[]) => { scheduled.push(args); } } } as unknown as MutationCtx;
  const action = {
    runMutation: (ref: Parameters<typeof getFunctionName>[0], args: never) =>
      getFunctionName(ref) === "auth:useDevice" ? useDevice._handler(ctx, args) : issueSession._handler(ctx, args),
    runQuery: (_ref: unknown, args: { sessionToken: string }) => resolveUserSession._handler(ctx, args),
  } as unknown as ActionCtx;
  const login = () => createDiscordSession._handler(action, { discordAccessToken: "discord-token" });
  return { db, ctx, action, login, rows, scheduled };
}

const originalSigningKey = process.env["SESSION_SIGNING_KEY"];
const originalDiscordClientId = process.env["DISCORD_CLIENT_ID"];
beforeEach(() => {
  process.env["DISCORD_CLIENT_ID"] = "test-client";
  process.env["SESSION_SIGNING_KEY"] = crypto.randomUUID();
});
afterEach(() => {
  spyOn(globalThis, "fetch").mockRestore();
  if (originalSigningKey === undefined) delete process.env["SESSION_SIGNING_KEY"];
  else process.env["SESSION_SIGNING_KEY"] = originalSigningKey;
  if (originalDiscordClientId === undefined) delete process.env["DISCORD_CLIENT_ID"];
  else process.env["DISCORD_CLIENT_ID"] = originalDiscordClientId;
});

function discordAuthorization(profile: Record<string, unknown> = { id: "123", username: "pilot", global_name: "Pilot", avatar: "abc" }) {
  return Response.json({
    application: { id: "test-client" },
    scopes: ["identify"],
    expires: new Date(Date.now() + 60_000).toISOString(),
    user: profile,
  });
}

it("verifies Discord once and resolves only the hashed session thereafter", async () => {
  const discord = spyOn(globalThis, "fetch").mockResolvedValue(discordAuthorization());
  const { db, ctx, action, login, rows, scheduled } = fixture();
  const driver = await db.insert("drivers", { username: "pilot", driverName: "Driver" });
  const { userId, sessionToken, expiresAt } = await login();
  expect(sessionToken).toMatch(/^ss_sess_[0-9a-f]{64}$/);
  const session = [...rows.values()].find(row => row.table === "userSessions")!;
  expect(session.token).toBe(await hashToken(sessionToken));
  expect(session.lastUsedAt).toBe(session.createdAt);
  expect(expiresAt).toBe(Number(session.createdAt) + USER_SESSION_TTL_MS);
  expect(scheduled[0]?.[0]).toBe(expiresAt);
  expect(rows.get(driver)?.userId).toBeUndefined();
  expect(await getSessionUser._handler(ctx, { sessionToken })).toMatchObject({
    _id: userId, name: "Pilot", discordUsername: "pilot",
    avatarUrl: "https://cdn.discordapp.com/avatars/123/abc.png", role: { name: "driver" },
  });
  expect(await requireCorrectionActor(action, sessionToken)).toEqual({ userId });
  await revokeSession._handler(ctx, { sessionToken });
  await revokeSession._handler(ctx, { sessionToken });
  expect(await getSessionUser._handler(ctx, { sessionToken })).toBeNull();
  await expect(requireCorrectionActor(action, sessionToken)).rejects.toThrow("Your session has expired");
  await expect(requireCorrectionActor(action, "ss_sess_invalid")).rejects.toThrow("Your session has expired");
  expect(discord).toHaveBeenCalledTimes(1);
});

it("rejects expired sessions and prunes only this user's expired credentials on re-login", async () => {
  const discord = spyOn(globalThis, "fetch").mockResolvedValue(discordAuthorization({ id: "123", username: "old" }));
  const { db, ctx, action, login, rows } = fixture();
  const first = await login();
  const expired = [...rows.values()].find(row => row.table === "userSessions")!;
  expired.expiresAt = Date.now();
  const unrelated = await db.insert("userSessions", { userId: "other", expiresAt: 0 });
  expect(await getSessionUser._handler(ctx, first)).toBeNull();
  await expect(requireCorrectionActor(action, first.sessionToken)).rejects.toThrow("Your session has expired");
  discord.mockResolvedValue(discordAuthorization({ id: "123", username: "new" }));
  const second = await login();
  expect(second.userId).toBe(first.userId);
  expect(second.sessionToken).not.toBe(first.sessionToken);
  expect(rows.has(String(expired._id))).toBeFalse();
  expect(rows.has(unrelated)).toBeTrue();
  expect(rows.get(first.userId)?.discordUsername).toBe("new");
  await db.delete(first.userId);
  await expect(requireCorrectionActor(action, second.sessionToken)).rejects.toThrow("Your session has expired");
});

it("never exchanges test or StewardSync tokens, denied OAuth, or incomplete profiles", async () => {
  const discord = spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 401 }));
  const { login, action, rows } = fixture();
  for (const discordAccessToken of ["ss_sess_fake", "test-mode-session:fake", "ss_mcp_fake"]) {
    await expect(createDiscordSession._handler(action, { discordAccessToken })).rejects.toThrow();
  }
  expect(discord).not.toHaveBeenCalled();
  await expect(login()).rejects.toThrow("Sign in with Discord again");
  discord.mockResolvedValue(discordAuthorization({ id: "123" }));
  await expect(login()).rejects.toThrow("Unable to verify Discord identity");
  expect(rows.size).toBe(0);
});

it("rejects wrong-app grants, malformed or unexpected scopes, expired grants and legacy profiles", async () => {
  const { login, rows } = fixture();
  const discord = spyOn(globalThis, "fetch");
  const valid = await discordAuthorization().json();
  for (const invalid of [
    { ...valid, application: { id: "other" } }, { ...valid, scopes: ["identify", "guilds"] },
    { ...valid, scopes: ["email"] }, { ...valid, scopes: [] },
    { ...valid, scopes: ["identify", null] }, { ...valid, expires: "invalid" },
    { ...valid, expires: new Date(0).toISOString() }, valid.user,
  ]) {
    discord.mockResolvedValueOnce(Response.json(invalid));
    await expect(login()).rejects.toThrow();
  }
  expect(rows.size).toBe(0);
});

it("accepts returning-user grants where Discord retains the legacy email scope without storing email", async () => {
  const { login, rows } = fixture();
  const valid = await discordAuthorization({ id: "123", username: "pilot", global_name: "Pilot", email: "pilot@example.com" }).json();
  spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
    ...valid,
    scopes: ["email", "identify"],
  }));
  const session = await login();
  expect(session.sessionToken).toMatch(/^ss_sess_[0-9a-f]{64}$/);
  expect(rows.get(session.userId)).not.toHaveProperty("email");
});

it("fails closed without a configured client", async () => {
  delete process.env["DISCORD_CLIENT_ID"];
  const discord = spyOn(globalThis, "fetch");
  await expect(fixture().login()).rejects.toThrow("not configured");
  expect(discord).not.toHaveBeenCalled();
});

it("rejects legacy, expired and future sessions", () => {
  const now = Date.now();
  for (const row of [
    { createdAt: now, expiresAt: now + 30 * 86_400_000 },
    { createdAt: now - 1, expiresAt: now }, { createdAt: now + 1, expiresAt: now + 1000 },
  ]) expect(isSessionActive(row, now)).toBeFalse();
});

it("revokes another device while preserving the current one", async () => {
  spyOn(globalThis, "fetch").mockImplementation(async () => discordAuthorization());
  const { ctx, login } = fixture();
  const first = await login();
  const second = await login();
  const sessions = await listSessions._handler(ctx, second);
  expect(sessions).toHaveLength(2);
  for (const row of sessions) expect(row).not.toHaveProperty("token");
  await revokeOtherSession._handler(ctx, { ...second, sessionId: sessions.find(s => !s.current)!._id });
  expect(await getSessionUser._handler(ctx, first)).toBeNull();
  expect(await getSessionUser._handler(ctx, second)).not.toBeNull();
});

it("enforces ownership and limits global logout to one account", async () => {
  const discord = spyOn(globalThis, "fetch").mockImplementation(async () => discordAuthorization());
  const { ctx, login } = fixture();
  const first = await login();
  const second = await login();
  const current = (await listSessions._handler(ctx, first)).find(s => s.current)!;
  await expect(revokeOtherSession._handler(ctx, { ...first, sessionId: current._id })).rejects.toThrow("another");
  discord.mockImplementation(async () => discordAuthorization({ id: "999", username: "other" }));
  const other = await login();
  await expect(revokeOtherSession._handler(ctx, { ...other, sessionId: current._id })).rejects.toThrow("another");
  await revokeAllSessions._handler(ctx, second);
  expect(await getSessionUser._handler(ctx, first)).toBeNull();
  expect(await getSessionUser._handler(ctx, second)).toBeNull();
  expect((await getSessionUser._handler(ctx, other))?._id).toBe(other.userId);
});

it("revokes all target sessions on role change", async () => {
  const discord = spyOn(globalThis, "fetch").mockImplementation(async () => discordAuthorization());
  const { ctx, login, db } = fixture();
  const first = await login();
  const second = await login();
  discord.mockImplementation(async () => discordAuthorization({ id: "456", username: "admin" }));
  const admin = await login();
  await db.patch(admin.userId, { roleId: await db.insert("roles", { name: "league_manager" }) });
  const roleId = await db.insert("roles", { name: "steward" });
  const change = { userId: first.userId, currentUserId: admin.userId, roleId };
  await expect(updateRole._handler(ctx, { ...change, sessionToken: first.sessionToken })).rejects.toThrow("Unauthorized");
  expect(await getSessionUser._handler(ctx, first)).not.toBeNull();
  await updateRole._handler(ctx, { ...change, sessionToken: admin.sessionToken });
  expect(await getSessionUser._handler(ctx, first)).toBeNull();
  expect(await getSessionUser._handler(ctx, second)).toBeNull();
  expect(await getSessionUser._handler(ctx, admin)).not.toBeNull();
});

function browser(action: ActionCtx) {
  return (operation: string, cookie = "", site = "same-origin", idle = false) => handleSessionRequest(action,
    new Request("https://app.example/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-StewardSync": "session", Cookie: cookie, "Sec-Fetch-Site": site },
      body: JSON.stringify({ operation, idle, discordAccessToken: operation === "login" ? "discord-token" : undefined }),
    }));
}

it("renews only with the HttpOnly cookie and invalidates both credentials on logout", async () => {
  const discord = spyOn(globalThis, "fetch").mockImplementation(async () => discordAuthorization());
  const { ctx, action, rows } = fixture();
  const request = browser(action);
  const response = await request("login");
  const header = response.headers.get("Set-Cookie")!;
  expect(header).toContain("Secure; HttpOnly; SameSite=Strict");
  expect(header).toContain("Max-Age=2592000");
  const cookie = header.split(";")[0];
  const session = await response.json();
  expect(session.expiresAt - Date.now()).toBeLessThanOrEqual(USER_SESSION_TTL_MS);
  expect(session.deviceExpiresAt - Date.now()).toBeGreaterThan(6 * 86_400_000);
  expect(JSON.stringify([session, ...rows.values()])).not.toContain(cookie.split("=")[1]);
  expect((await request("refresh", session.sessionToken)).status).toBe(401);
  expect((await request("refresh", cookie, "cross-site")).status).toBe(403);
  const fresh = await (await request("refresh", cookie)).json();
  expect(fresh.userId).toBe(session.userId);
  expect(await getSessionUser._handler(ctx, fresh)).toMatchObject({ _id: session.userId });
  expect(await getSessionUser._handler(ctx, { sessionToken: fresh.sessionToken + "a" })).toBeNull();
  expect((await listSessions._handler(ctx, fresh))).toMatchObject([{ current: true }]);
  expect(discord).toHaveBeenCalledTimes(1);
  expect((await request("logout", cookie)).headers.get("Set-Cookie")).toContain("Max-Age=0");
  expect((await request("refresh", cookie)).status).toBe(401);
  expect(await getSessionUser._handler(ctx, fresh)).toBeNull();
});

it("expires idle browser sessions on the server", async () => {
  spyOn(globalThis, "fetch").mockImplementation(async () => discordAuthorization());
  const { action, ctx, rows } = fixture();
  const request = browser(action);
  const response = await request("login");
  const cookie = response.headers.get("Set-Cookie")!.split(";")[0];
  const session = await response.json();
  const lastActivity = Date.now() - 2 * 86_400_000;
  rows.get(session.sessionId)!.lastUsedAt = lastActivity;
  expect((await request("refresh", cookie, "same-origin", true)).status).toBe(200);
  expect(rows.get(session.sessionId)!.lastUsedAt).toBe(lastActivity);
  expect((await request("refresh", cookie)).status).toBe(200);
  expect(rows.get(session.sessionId)!.lastUsedAt).toBeGreaterThan(lastActivity);
  rows.get(session.sessionId)!.lastUsedAt = Date.now() - IDLE_TTL;
  expect(await getSessionUser._handler(ctx, session)).toBeNull();
  expect((await request("refresh", cookie)).status).toBe(401);
});

it("allows only a verified league manager to sign another user out on every device", async () => {
  const discord = spyOn(globalThis, "fetch").mockImplementation(async () => discordAuthorization());
  const { action, ctx, login, db, rows } = fixture();
  const request = browser(action);
  const devices = [await request("login"), await request("login")];
  const sessions = await Promise.all(devices.map(r => r.json()));
  const userId = sessions[0].userId;
  discord.mockImplementation(async () => discordAuthorization({ id: "789", username: "manager" }));
  const admin = await login();
  const args = { currentUserId: admin.userId, sessionToken: admin.sessionToken, userId };
  for (const name of ["driver", "steward", "head_steward", "event_manager"]) {
    await db.patch(admin.userId, { roleId: await db.insert("roles", { name }) });
    await expect(revokeUserSessions._handler(ctx, args)).rejects.toThrow("Unauthorized");
  }
  await db.patch(admin.userId, { roleId: await db.insert("roles", { name: "league_manager" }) });
  await expect(revokeUserSessions._handler(ctx, { ...args, sessionToken: sessions[0].sessionToken })).rejects.toThrow("Unauthorized");
  await expect(revokeUserSessions._handler(ctx, { ...args, userId: admin.userId })).rejects.toThrow("yourself");
  await revokeUserSessions._handler(ctx, args);
  for (const session of sessions) expect(await getSessionUser._handler(ctx, session)).toBeNull();
  for (const device of devices) {
    const cookie = device.headers.get("Set-Cookie")!.split(";")[0];
    expect((await request("refresh", cookie)).status).toBe(401);
  }
  expect((await getSessionUser._handler(ctx, admin))?._id).toBe(admin.userId);
  expect([...rows.values()].find(row => row.table === "changeHistory")).toMatchObject({
    documentId: userId, changedByUserId: admin.userId, fieldName: "sessionsRevokedAt",
  });
});

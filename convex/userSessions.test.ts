import { afterEach, expect, it, spyOn } from "bun:test";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import { createDiscordSession, getSessionUser, issueSession, resolveUserSession, revokeSession } from "./auth";
import { requireCorrectionActor } from "./lib/discordAuth";
import { hashToken, USER_SESSION_TTL_MS } from "./lib/userSessions";

type Row = Record<string, unknown>;
function fixture() {
  const rows = new Map<string, Row>();
  let serial = 0;
  const db = {
    insert: async (table: string, data: Row) => {
      const id = table + ++serial;
      rows.set(id, { ...data, _id: id, table });
      return id;
    },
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
  const ctx = { db } as unknown as MutationCtx;
  const action = {
    runMutation: (_ref: unknown, args: Parameters<typeof issueSession._handler>[1]) => issueSession._handler(ctx, args),
    runQuery: (_ref: unknown, args: { sessionToken: string }) => resolveUserSession._handler(ctx, args),
  } as unknown as ActionCtx;
  const login = () => createDiscordSession._handler(action, { discordAccessToken: "discord-token" });
  return { db, ctx, action, login, rows };
}

afterEach(() => spyOn(globalThis, "fetch").mockRestore());

it("verifies Discord once, links the driver and resolves only the hashed session thereafter", async () => {
  const discord = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    id: "123", username: "pilot", global_name: "Pilot", avatar: "abc",
  }));
  const { db, ctx, action, login, rows } = fixture();
  const driver = await db.insert("drivers", { username: "pilot", driverName: "Driver" });
  const { userId, sessionToken, expiresAt } = await login();
  expect(sessionToken).toMatch(/^ss_sess_[0-9a-f]{64}$/);
  const session = [...rows.values()].find(row => row.table === "userSessions")!;
  expect(session.token).toBe(await hashToken(sessionToken));
  expect(session.lastUsedAt).toBe(session.createdAt);
  expect(expiresAt).toBe(Number(session.createdAt) + USER_SESSION_TTL_MS);
  expect(rows.get(driver)?.userId).toBe(userId);
  expect(await getSessionUser._handler(ctx, { sessionToken })).toMatchObject({
    _id: userId, name: "Pilot", discordUsername: "pilot", officialName: "Driver",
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
  const discord = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "123", username: "old" }));
  const { db, ctx, action, login, rows } = fixture();
  const first = await login();
  const expired = [...rows.values()].find(row => row.table === "userSessions")!;
  expired.expiresAt = Date.now();
  const unrelated = await db.insert("userSessions", { userId: "other", expiresAt: 0 });
  expect(await getSessionUser._handler(ctx, first)).toBeNull();
  await expect(requireCorrectionActor(action, first.sessionToken)).rejects.toThrow("Your session has expired");
  discord.mockResolvedValue(Response.json({ id: "123", username: "new" }));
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
  for (const discordAccessToken of ["ss_sess_fake", "test-mode-session:fake"]) {
    await expect(createDiscordSession._handler(action, { discordAccessToken })).rejects.toThrow();
  }
  expect(discord).not.toHaveBeenCalled();
  await expect(login()).rejects.toThrow("Sign in with Discord again");
  discord.mockResolvedValue(Response.json({ id: "123" }));
  await expect(login()).rejects.toThrow("Unable to verify Discord identity");
  expect(rows.size).toBe(0);
});

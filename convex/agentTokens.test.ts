import { expect, it } from "bun:test";
import { getFunctionName } from "convex/server";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import {
  authenticateToken, create, getAccessPolicy, getMyAccess, insertToken, list, markRevoked,
  revoke, revokeAll, revokeAllTokens, saveAccessPolicy, touchLastUsed, updateAccessPolicy,
} from "./agentTokens";
import { hasScopeAndRole, hashAgentToken, isValidAgentTokenFormat, type AgentRole } from "./lib/agentTokens";
import { generateSessionToken, hashToken } from "./lib/userSessions";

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
    get: async (id: string) => rows.get(id) ?? null,
    patch: async (id: string, data: Row) => Object.assign(rows.get(id)!, data),
    query: (table: string) => {
      let matches = [...rows.values()].filter(row => row.table === table);
      const result = { collect: async () => matches, unique: async () => matches[0] ?? null };
      return {
        ...result,
        withIndex: (_name: string, filter: (q: unknown) => void) => {
          filter({ eq: (key: string, value: unknown) => {
            matches = matches.filter(row => row[key] === value);
          } });
          return result;
        },
      };
    },
  };
  const ctx = { db } as unknown as MutationCtx;
  const action = {
    runMutation: (ref: Parameters<typeof getFunctionName>[0], args: never) => {
      switch (getFunctionName(ref)) {
        case "agentTokens:insertToken": return insertToken._handler(ctx, args);
        case "agentTokens:markRevoked": return markRevoked._handler(ctx, args);
        case "agentTokens:revokeAllTokens": return revokeAllTokens._handler(ctx, args);
        case "agentTokens:saveAccessPolicy": return saveAccessPolicy._handler(ctx, args);
        default: throw new Error("Unexpected mutation");
      }
    },
  } as unknown as ActionCtx;

  async function login(role: AgentRole) {
    const roleId = await db.insert("roles", { name: role });
    const userId = await db.insert("users", { name: role, roleId });
    const sessionToken = generateSessionToken();
    const sessionId = await db.insert("userSessions", {
      userId, token: await hashToken(sessionToken), createdAt: Date.now(), expiresAt: Date.now() + 60_000,
    });
    return {
      roleId, userId, sessionId,
      mint: (options: Partial<Parameters<typeof create._handler>[1]> = {}) =>
        create._handler(action, { sessionToken, name: " Assistant ", scopes: ["read:reports"], ...options }),
      list: (includeAllForAdmin = false) => list._handler(ctx, { sessionToken, includeAllForAdmin }),
      revoke: (tokenId: Parameters<typeof revoke._handler>[1]["tokenId"]) =>
        revoke._handler(action, { sessionToken, tokenId }),
      revokeAll: () => revokeAll._handler(action, { sessionToken }),
      access: () => getMyAccess._handler(ctx, { sessionToken }),
      policy: () => getAccessPolicy._handler(ctx, { sessionToken }),
      setPolicy: (allowedRoles: AgentRole[], allowedUserIds: string[] = []) =>
        updateAccessPolicy._handler(action, { sessionToken, allowedRoles, allowedUserIds: allowedUserIds as never }),
    };
  }
  return { rows, ctx, login };
}

it("returns a one-time secret and persists only its SHA-256 hash and display prefix", async () => {
  const { rows, login } = fixture();
  const owner = await login("head_steward");
  const result = await owner.mint({ roleScope: "steward", scopes: [" read:reports ", "read:reports"], expiresInDays: 1 });
  expect(result.token).toMatch(/^ss_mcp_[0-9a-f]{64}$/);
  expect(isValidAgentTokenFormat(result.token)).toBeTrue();
  expect(isValidAgentTokenFormat(result.token + " ")).toBeFalse();
  expect(result.tokenPrefix).toBe(result.token.slice(0, 15));
  expect(result.expiresAt).toBe(result.createdAt + 86_400_000);
  expect(result).toMatchObject({ mode: "read_only", roleScope: "steward", name: "Assistant", scopes: ["read:reports"] });
  expect(rows.get(result.tokenId)).toMatchObject({
    tokenHash: await hashToken(result.token), tokenPrefix: result.tokenPrefix, createdByUserId: owner.userId,
  });
  expect(JSON.stringify([...rows.values()])).not.toContain(result.token);
  expect(JSON.stringify(await owner.list())).not.toContain(result.token);
});

it("restricts token management to head stewards, event managers, and league managers", async () => {
  const { login } = fixture();
  const driver = await login("driver");
  const steward = await login("steward");
  const headSteward = await login("head_steward");
  const eventManager = await login("event_manager");
  const leagueManager = await login("league_manager");

  const created = await headSteward.mint({ roleScope: "driver" });
  expect(created.roleScope).toBe("driver");
  expect((await eventManager.mint({ roleScope: "steward" })).roleScope).toBe("steward");
  expect((await leagueManager.mint()).roleScope).toBe("league_manager");

  for (const denied of [driver, steward]) {
    await expect(denied.mint()).rejects.toThrow("Unauthorized");
    await expect(denied.list()).rejects.toThrow("Unauthorized");
    await expect(denied.revoke(created.tokenId)).rejects.toThrow("Unauthorized");
  }
});

it("rejects unsafe or invalid requests before storing a token", async () => {
  const { login } = fixture();
  const owner = await login("head_steward");
  for (const scopes of [[], [" "], ["write:reports"], ["read:series", "read:unknown"]]) {
    await expect(owner.mint({ scopes })).rejects.toThrow("scope");
  }
  for (const name of ["  ", "x".repeat(81)]) await expect(owner.mint({ name })).rejects.toThrow("name");
  for (const expiresInDays of [0, -1, 366, 1.1, NaN, Infinity]) {
    await expect(owner.mint({ expiresInDays })).rejects.toThrow("Expiration");
  }
  await expect(owner.mint({ roleScope: "league_manager" })).rejects.toThrow("cannot exceed");
  await expect(owner.mint({ roleScope: "driver", scopes: ["read:reviews"] })).rejects.toThrow("read:reviews");
  expect(await owner.list()).toEqual([]);
});

it("caps access at the token role and immediately applies demotions and scope minimums", async () => {
  const { ctx, rows, login } = fixture();
  const owner = await login("head_steward");
  const { token, tokenId } = await owner.mint({ scopes: ["read:reviews"] });
  const tokenHash = await hashAgentToken(token);
  const auth = () => authenticateToken._handler(ctx, { tokenHash });
  rows.get(tokenId)!.scopes = ["read:reviews", "write:series", "read:unknown"];
  expect(await auth()).toMatchObject({
    tokenId, tokenName: "Assistant", userId: owner.userId, effectiveRole: "head_steward",
    mode: "read_only", scopes: ["read:reviews"],
  });
  rows.get(owner.roleId)!.name = "league_manager";
  expect((await auth())?.effectiveRole).toBe("head_steward");
  expect(hasScopeAndRole((await auth())!, "read:reviews")).toBeTrue();
  expect(hasScopeAndRole((await auth())!, "read:series")).toBeFalse();
  rows.get(owner.roleId)!.name = "driver";
  // Without an individual allowlist entry, demoting to a disallowed role blocks MCP auth.
  expect(await auth()).toBeNull();
  // Granting the driver an explicit user exception keeps the token active, capped at driver.
  const admin = await login("league_manager");
  await admin.setPolicy(["head_steward", "event_manager", "league_manager"], [owner.userId]);
  const demoted = (await auth())!;
  expect(demoted.effectiveRole).toBe("driver");
  expect(hasScopeAndRole(demoted, "read:reviews")).toBeFalse();
  expect(hasScopeAndRole(demoted, null, "steward")).toBeFalse();
  rows.get(owner.roleId)!.name = "unknown";
  expect(await auth()).toBeNull();
  rows.delete(owner.roleId);
  expect(await auth()).toBeNull();
});

it("allows league managers to configure allowed roles and specific users dynamically", async () => {
  const { ctx, login } = fixture();
  const driver = await login("driver");
  const steward = await login("steward");
  const headSteward = await login("head_steward");
  const admin = await login("league_manager");

  // Defaults match head_steward, event_manager, league_manager.
  expect(await driver.access()).toMatchObject({ canAccess: false, canConfigure: false });
  expect(await steward.access()).toMatchObject({ canAccess: false, canConfigure: false });
  expect(await headSteward.access()).toMatchObject({ canAccess: true, canConfigure: false });
  expect(await admin.access()).toMatchObject({ canAccess: true, canConfigure: true });

  // Non-league managers cannot read or update access policy.
  await expect(headSteward.policy()).rejects.toThrow("Unauthorized");
  await expect(headSteward.setPolicy(["steward"], [])).rejects.toThrow("Unauthorized");

  // Grant steward role + specific driver; omit league_manager to verify it is always preserved.
  const saved = await admin.setPolicy(["steward"], [driver.userId, driver.userId]);
  expect(saved.allowedRoles).toEqual(["steward", "league_manager"]);
  expect(saved.allowedUserIds).toEqual([driver.userId]);

  const policy = await admin.policy();
  expect(policy.allowedRoles).toEqual(["steward", "league_manager"]);
  expect(policy.allowedUsers).toHaveLength(1);
  expect(policy.allowedUsers[0]._id).toBe(driver.userId);

  // Driver (allowlisted) and steward (role enabled) can now mint/list/authenticate; head_steward is blocked.
  expect((await driver.access()).canAccess).toBeTrue();
  expect((await steward.access()).canAccess).toBeTrue();
  expect((await headSteward.access()).canAccess).toBeFalse();
  await expect(headSteward.mint()).rejects.toThrow("Unauthorized");

  const driverToken = await driver.mint({ roleScope: "driver", scopes: ["read:reports"] });
  expect(await authenticateToken._handler(ctx, { tokenHash: await hashAgentToken(driverToken.token) })).toMatchObject({
    effectiveRole: "driver",
  });
  const stewardToken = await steward.mint({ roleScope: "steward", scopes: ["read:reviews"] });
  expect(await authenticateToken._handler(ctx, { tokenHash: await hashAgentToken(stewardToken.token) })).toMatchObject({
    effectiveRole: "steward",
  });

  // Removing the driver exception immediately blocks both UI access and existing token auth.
  await admin.setPolicy(["head_steward", "event_manager", "league_manager"], []);
  expect((await driver.access()).canAccess).toBeFalse();
  expect(await authenticateToken._handler(ctx, { tokenHash: await hashAgentToken(driverToken.token) })).toBeNull();
  await expect(driver.list()).rejects.toThrow("Unauthorized");
});

it("rejects unknown hashes, expired tokens and deleted owners", async () => {
  const { ctx, rows, login } = fixture();
  const owner = await login("head_steward");
  const { token, expiresAt } = await owner.mint({ roleScope: "driver", expiresInDays: 1 });
  const tokenHash = await hashAgentToken(token);
  expect(await authenticateToken._handler(ctx, { tokenHash: "unknown" })).toBeNull();
  expect(await authenticateToken._handler(ctx, { tokenHash, now: expiresAt })).toBeNull();
  rows.delete(owner.userId);
  expect(await authenticateToken._handler(ctx, { tokenHash })).toBeNull();
});

it("lists newest first without hashes and limits global access to opted-in league managers", async () => {
  const { rows, ctx, login } = fixture();
  const owner = await login("event_manager");
  const admin = await login("league_manager");
  const first = await owner.mint();
  // Keep the token within the compatibility lifetime while making it older for sorting.
  rows.get(first.tokenId)!.createdAt = Date.now() - 1_000;
  const second = await admin.mint();
  expect(await owner.list(true)).toHaveLength(1);
  expect(await admin.list()).toHaveLength(1);
  const all = await admin.list(true);
  expect(all.map(item => item._id)).toEqual([second.tokenId, first.tokenId]);
  expect(all[1]).toMatchObject({ createdByName: "event_manager", status: "active" });
  for (const item of all) expect(item).not.toHaveProperty("tokenHash");
  rows.get(owner.sessionId)!.expiresAt = Date.now();
  await expect(owner.list()).rejects.toThrow("Your session has expired");
  await expect(list._handler(ctx, { sessionToken: "invalid" })).rejects.toThrow("Your session has expired");
});

it("allows owner and league manager revocation and preserves the original actor and time", async () => {
  const { rows, ctx, login } = fixture();
  const owner = await login("head_steward");
  const other = await login("event_manager");
  const admin = await login("league_manager");
  const { tokenId, token } = await owner.mint();
  await expect(other.revoke(tokenId)).rejects.toThrow("Unauthorized");
  const revokedAt = await owner.revoke(tokenId);
  expect(await admin.revoke(tokenId)).toBe(revokedAt);
  expect(rows.get(tokenId)).toMatchObject({ revokedAt, revokedByUserId: owner.userId });
  expect(await authenticateToken._handler(ctx, { tokenHash: await hashAgentToken(token) })).toBeNull();
  expect((await owner.list())[0].status).toBe("revoked");
  const next = await owner.mint();
  await admin.revoke(next.tokenId);
  expect(rows.get(next.tokenId)?.revokedByUserId).toBe(admin.userId);
});

it("updates usage on first use and at the 60-second boundary", async () => {
  const { ctx, rows, login } = fixture();
  const { tokenId } = await (await login("head_steward")).mint();
  const touch = (usedAt: number) => touchLastUsed._handler(ctx, { tokenId, usedAt });
  await touch(1000);
  expect(rows.get(tokenId)?.lastUsedAt).toBe(1000);
  await touch(60_999);
  expect(rows.get(tokenId)?.lastUsedAt).toBe(1000);
  await touch(61_000);
  expect(rows.get(tokenId)?.lastUsedAt).toBe(61_000);
});

it("bounds legacy tokens without expiresAt from their creation time", async () => {
  const { ctx, rows, login } = fixture();
  const owner = await login("head_steward");
  const created = await owner.mint();
  const row = rows.get(created.tokenId)!;
  delete row.expiresAt;
  expect(await authenticateToken._handler(ctx, { tokenHash: await hashAgentToken(created.token), now: Number(row.createdAt) + 365 * 86_400_000 - 1 })).not.toBeNull();
  expect(await authenticateToken._handler(ctx, { tokenHash: await hashAgentToken(created.token), now: Number(row.createdAt) + 365 * 86_400_000 })).toBeNull();
});

it("supports emergency revocation of every token owned by the signed-in account", async () => {
  const { ctx, rows, login } = fixture();
  const owner = await login("head_steward");
  const first = await owner.mint();
  const second = await owner.mint();
  const result = await owner.revokeAll();
  expect(result.count).toBe(2);
  expect(rows.get(first.tokenId)?.revokedByUserId).toBe(owner.userId);
  expect(rows.get(second.tokenId)?.revokedByUserId).toBe(owner.userId);
  expect(await authenticateToken._handler(ctx, { tokenHash: await hashAgentToken(first.token) })).toBeNull();
});


it("checks session revocation in the same transaction as each agent credential change", async () => {
  const { rows, login } = fixture();
  const admin = await login("league_manager");
  const { tokenId } = await admin.mint();
  rows.delete(admin.sessionId);
  await expect(admin.mint()).rejects.toThrow("session has expired");
  await expect(admin.setPolicy(["driver"])).rejects.toThrow("session has expired");
  await expect(admin.revoke(tokenId)).rejects.toThrow("session has expired");
  await expect(admin.revokeAll()).rejects.toThrow("session has expired");
  expect(rows.get(tokenId)?.revokedAt).toBeUndefined();
});

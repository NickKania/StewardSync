import type { ApiFromModules } from "convex/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import {
  AGENT_READ_SCOPES, AGENT_ROLES, AGENT_SCOPE_DEFINITIONS, AGENT_TOKEN_LAST_USED_THROTTLE_MS,
  AGENT_TOKEN_DEFAULT_TTL_DAYS, AGENT_TOKEN_MAX_TTL_DAYS, AGENT_TOKEN_MODE, DEFAULT_AGENT_ACCESS_ROLES,
  generateAgentToken, getAgentTokenExpiresAt, getAgentTokenPrefix, getAgentTokenStatus, getEffectiveRole,
  hasAgentAccess, hashAgentToken, isAgentRole, isRoleAtLeast,
  normalizeAllowedAgentRoles, validateRequestedScopes, type AgentReadScope, type AgentRole,
} from "./lib/agentTokens";
import { getCurrentUserRole, requireExactRole, requireRole } from "./lib/auth";
import { UserFacingError } from "./lib/errors";
import { requireSessionActor } from "./lib/userSessions";
import { protectedQuery } from "./lib/protected";

const roleValidator = v.union(...AGENT_ROLES.map(role => v.literal(role)));
const sessionToken = v.string();
const tokenId = v.id("agentTokens");

// Derive references from the mutations without circularity through generated `internal`.
type TokenApi = ApiFromModules<{
  agentTokens: {
    insertToken: typeof insertToken;
    markRevoked: typeof markRevoked;
    revokeAllTokens: typeof revokeAllTokens;
    saveAccessPolicy: typeof saveAccessPolicy;
  };
}>;
const mutations: TokenApi["agentTokens"] = (internal as unknown as TokenApi).agentTokens;

async function readAccessPolicy(ctx: QueryCtx): Promise<{
  allowedRoles: AgentRole[];
  allowedUserIds: Id<"users">[];
  updatedAt?: number;
  updatedByUserId?: Id<"users">;
}> {
  const settings = await ctx.db
    .query("agentAccessSettings")
    .withIndex("by_key", q => q.eq("key", "default"))
    .unique();
  if (!settings) {
    return {
      allowedRoles: [...DEFAULT_AGENT_ACCESS_ROLES],
      allowedUserIds: [],
    };
  }
  return {
    allowedRoles: normalizeAllowedAgentRoles(settings.allowedRoles),
    allowedUserIds: settings.allowedUserIds,
    updatedAt: settings.updatedAt,
    updatedByUserId: settings.updatedByUserId,
  };
}

async function assertAgentAccess(ctx: QueryCtx, userId: Id<"users">): Promise<AgentRole> {
  const role = await getCurrentUserRole(ctx, userId);
  if (!isAgentRole(role)) throw new UserFacingError("Invalid account role.");
  const policy = await readAccessPolicy(ctx);
  if (!hasAgentAccess(policy, userId, role)) {
    throw new UserFacingError("Unauthorized. You do not have access to Agent Connections.");
  }
  return role;
}

export const getMyAccess = protectedQuery({
  handler: async (ctx) => {
    const policy = await readAccessPolicy(ctx);
    const { userId, role: roleName } = ctx.actor;
    return {
      canAccess: hasAgentAccess(policy, userId, roleName),
      canConfigure: roleName === "league_manager",
      allowedRoles: policy.allowedRoles,
    };
  },
});

export const getAccessPolicy = protectedQuery({
  handler: async (ctx) => {
    await requireExactRole(ctx, ctx.actor.userId, ["league_manager"]);
    const policy = await readAccessPolicy(ctx);
    const allowedUsers = (await Promise.all(
      policy.allowedUserIds.map(async (id) => {
        const entry = await ctx.db.get(id);
        if (!entry) return null;
        const entryRole = await ctx.db.get(entry.roleId);
        return {
          _id: entry._id,
          name: entry.name,
          officialName: entry.officialName,
          roleName: entryRole?.name ?? "driver",
          roleDisplayName: entryRole?.displayName ?? "Driver",
        };
      }),
    )).filter((item): item is NonNullable<typeof item> => item !== null);
    const updatedByName = policy.updatedByUserId
      ? (await ctx.db.get(policy.updatedByUserId))?.name ?? "Deleted user"
      : undefined;
    return {
      allowedRoles: policy.allowedRoles,
      allowedUserIds: allowedUsers.map(entry => entry._id),
      allowedUsers,
      updatedAt: policy.updatedAt,
      updatedByName,
    };
  },
});

export const updateAccessPolicy = action({
  args: {
    sessionToken,
    allowedRoles: v.array(roleValidator),
    allowedUserIds: v.array(v.id("users")),
  },
  handler: async (ctx, args) => {
    return ctx.runMutation(mutations.saveAccessPolicy, {
      sessionToken: args.sessionToken,
      allowedRoles: args.allowedRoles,
      allowedUserIds: args.allowedUserIds,
    });
  },
});

export const saveAccessPolicy = internalMutation({
  args: {
    sessionToken,
    allowedRoles: v.array(roleValidator),
    allowedUserIds: v.array(v.id("users")),
  },
  handler: async (ctx, args) => {
    const { userId: currentUserId } = await requireSessionActor(ctx, args.sessionToken);
    await requireExactRole(ctx, currentUserId, ["league_manager"]);
    const allowedRoles = normalizeAllowedAgentRoles(args.allowedRoles);
    const uniqueUserIds: Id<"users">[] = [];
    const seen = new Set<string>();
    for (const id of args.allowedUserIds) {
      if (seen.has(id)) continue;
      const targetUser = await ctx.db.get(id);
      if (!targetUser) throw new UserFacingError("One or more selected users no longer exist.");
      seen.add(id);
      uniqueUserIds.push(id);
    }
    const updatedAt = Date.now();
    const existing = await ctx.db
      .query("agentAccessSettings")
      .withIndex("by_key", q => q.eq("key", "default"))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        allowedRoles,
        allowedUserIds: uniqueUserIds,
        updatedAt,
        updatedByUserId: currentUserId,
      });
    } else {
      await ctx.db.insert("agentAccessSettings", {
        key: "default",
        allowedRoles,
        allowedUserIds: uniqueUserIds,
        updatedAt,
        updatedByUserId: currentUserId,
      });
    }
    return { allowedRoles, allowedUserIds: uniqueUserIds, updatedAt };
  },
});

export const create = action({
  args: {
    sessionToken, name: v.string(), roleScope: v.optional(roleValidator),
    scopes: v.array(v.string()), expiresInDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const name = args.name.trim();
    if (!name || name.length > 80) throw new UserFacingError("Token names must be 1 to 80 characters long.");
    const { expiresInDays } = args;
    if (expiresInDays !== undefined && (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > AGENT_TOKEN_MAX_TTL_DAYS)) {
      throw new UserFacingError(`Expiration must be a whole number of days from 1 to ${AGENT_TOKEN_MAX_TTL_DAYS}.`);
    }
    const scopes = validateRequestedScopes(args.scopes);
    const token = generateAgentToken();
    const tokenPrefix = getAgentTokenPrefix(token);
    const result = await ctx.runMutation(mutations.insertToken, {
      sessionToken: args.sessionToken, name, requestedRoleScope: args.roleScope, scopes,
      expiresInDays: expiresInDays ?? AGENT_TOKEN_DEFAULT_TTL_DAYS,
      tokenHash: await hashAgentToken(token), tokenPrefix,
    });
    return { ...result, token, tokenPrefix, name, mode: AGENT_TOKEN_MODE };
  },
});

export const insertToken = internalMutation({
  args: {
    sessionToken, name: v.string(), requestedRoleScope: v.optional(roleValidator),
    scopes: v.array(v.string()), expiresInDays: v.optional(v.number()),
    tokenHash: v.string(), tokenPrefix: v.string(),
  },
  handler: async (ctx, args) => {
    const { userId: currentUserId } = await requireSessionActor(ctx, args.sessionToken);
    const role = await assertAgentAccess(ctx, currentUserId);
    const roleScope = args.requestedRoleScope ?? role;
    if (!isRoleAtLeast(role, roleScope)) throw new UserFacingError("Token role cannot exceed your current role.");
    const scopes = validateRequestedScopes(args.scopes);
    for (const scope of scopes) {
      const definition = AGENT_SCOPE_DEFINITIONS.find(item => item.scope === scope);
      if (!definition || !isRoleAtLeast(roleScope, definition.minRole)) {
        throw new UserFacingError(`The ${roleScope} role cannot use ${scope}.`);
      }
    }
    const createdAt = Date.now();
    const expiresAt = createdAt + (args.expiresInDays ?? AGENT_TOKEN_DEFAULT_TTL_DAYS) * 86_400_000;
    const tokenId = await ctx.db.insert("agentTokens", {
      name: args.name, tokenHash: args.tokenHash, tokenPrefix: args.tokenPrefix,
      createdByUserId: currentUserId, mode: AGENT_TOKEN_MODE, roleScope, scopes, createdAt, expiresAt,
    });
    return { tokenId, createdAt, expiresAt, roleScope, scopes };
  },
});

export const list = protectedQuery({
  args: { includeAllForAdmin: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const now = Date.now();
    const userId = ctx.actor.userId;
    const roleName = await assertAgentAccess(ctx, userId);
    const query = ctx.db.query("agentTokens");
    const tokens = args.includeAllForAdmin && roleName === "league_manager"
      ? await query.collect()
      : await query.withIndex("by_created_by", q => q.eq("createdByUserId", userId)).collect();
    const names = new Map<Id<"users">, string>();
    for (const token of tokens) {
      const id = token.createdByUserId;
      if (!names.has(id)) names.set(id, (await ctx.db.get(id))?.name ?? "Deleted user");
    }
    return tokens.sort((a, b) => b.createdAt - a.createdAt).map(token => ({
      _id: token._id, name: token.name, tokenPrefix: token.tokenPrefix, mode: token.mode,
      roleScope: token.roleScope, scopes: token.scopes, createdByUserId: token.createdByUserId,
      createdByName: names.get(token.createdByUserId)!, createdAt: token.createdAt,
      expiresAt: getAgentTokenExpiresAt(token), lastUsedAt: token.lastUsedAt, revokedAt: token.revokedAt,
      revokedByUserId: token.revokedByUserId, status: getAgentTokenStatus(token, now),
    }));
  },
});

export const revoke = action({
  args: { sessionToken, tokenId },
  handler: async (ctx, args) => {
    return ctx.runMutation(mutations.markRevoked, { sessionToken: args.sessionToken, tokenId: args.tokenId });
  },
});

/** Revoke every MCP credential owned by the authenticated account. */
export const revokeAll = action({
  args: { sessionToken },
  handler: async (ctx, args) => {
    return ctx.runMutation(mutations.revokeAllTokens, { sessionToken: args.sessionToken });
  },
});

export const markRevoked = internalMutation({
  args: { sessionToken, tokenId },
  handler: async (ctx, { sessionToken, tokenId }) => {
    const { userId: currentUserId } = await requireSessionActor(ctx, sessionToken);
    const token = await ctx.db.get(tokenId);
    if (!token) throw new UserFacingError("Agent token not found.");
    if (token.createdByUserId === currentUserId) {
      await assertAgentAccess(ctx, currentUserId);
    } else {
      await requireRole(ctx, currentUserId, ["league_manager"]);
    }
    if (token.revokedAt !== undefined) return token.revokedAt;
    const revokedAt = Date.now();
    await ctx.db.patch(tokenId, { revokedAt, revokedByUserId: currentUserId });
    return revokedAt;
  },
});

export const revokeAllTokens = internalMutation({
  args: { sessionToken },
  handler: async (ctx, { sessionToken }) => {
    const { userId: currentUserId } = await requireSessionActor(ctx, sessionToken);
    await assertAgentAccess(ctx, currentUserId);
    const tokens = await ctx.db.query("agentTokens")
      .withIndex("by_created_by", q => q.eq("createdByUserId", currentUserId))
      .collect();
    const revokedAt = Date.now();
    let count = 0;
    for (const token of tokens) {
      if (token.revokedAt !== undefined) continue;
      await ctx.db.patch(token._id, { revokedAt, revokedByUserId: currentUserId });
      count++;
    }
    return { revokedAt, count };
  },
});

export const authenticateToken = internalQuery({
  args: { tokenHash: v.string(), now: v.optional(v.number()) },
  handler: async (ctx, { tokenHash, now }) => {
    const token = await ctx.db.query("agentTokens").withIndex("by_token_hash", q => q.eq("tokenHash", tokenHash)).unique();
    if (!token || getAgentTokenStatus(token, now) !== "active") return null;
    const user = await ctx.db.get(token.createdByUserId);
    if (!user) return null;
    const role = await ctx.db.get(user.roleId);
    const policy = await readAccessPolicy(ctx);
    if (!role || !hasAgentAccess(policy, user._id, role.name)) return null;
    const effectiveRole = getEffectiveRole(token.roleScope, role.name);
    if (!effectiveRole) return null;
    const scopes = token.scopes.filter((scope): scope is AgentReadScope => AGENT_READ_SCOPES.some(s => s === scope));
    return {
      tokenId: token._id, tokenName: token.name, userId: user._id, effectiveRole,
      scopes, mode: AGENT_TOKEN_MODE, lastUsedAt: token.lastUsedAt,
    };
  },
});

export const touchLastUsed = internalMutation({
  args: { tokenId, usedAt: v.number() },
  handler: async (ctx, { tokenId, usedAt }) => {
    const token = await ctx.db.get(tokenId);
    if (token && (!token.lastUsedAt || usedAt - token.lastUsedAt >= AGENT_TOKEN_LAST_USED_THROTTLE_MS)) {
      await ctx.db.patch(tokenId, { lastUsedAt: usedAt });
    }
  },
});

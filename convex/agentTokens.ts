import type { ApiFromModules } from "convex/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery, query, type QueryCtx } from "./_generated/server";
import {
  AGENT_READ_SCOPES, AGENT_ROLES, AGENT_SCOPE_DEFINITIONS, AGENT_TOKEN_LAST_USED_THROTTLE_MS,
  AGENT_TOKEN_MODE, DEFAULT_AGENT_ACCESS_ROLES, generateAgentToken, getAgentTokenPrefix,
  getAgentTokenStatus, getEffectiveRole, hasAgentAccess, hashAgentToken, isAgentRole, isRoleAtLeast,
  normalizeAllowedAgentRoles, validateRequestedScopes, type AgentReadScope, type AgentRole,
} from "./lib/agentTokens";
import { getCurrentUserRole, requireExactRole, requireRole } from "./lib/auth";
import { requireCorrectionActor } from "./lib/discordAuth";
import { UserFacingError } from "./lib/errors";
import { getValidTestSessionUser } from "./lib/testMode";
import { findSession } from "./lib/userSessions";

const roleValidator = v.union(...AGENT_ROLES.map(role => v.literal(role)));
const sessionToken = v.string();
const tokenId = v.id("agentTokens");

// Derive references from the mutations without circularity through generated `internal`.
type TokenApi = ApiFromModules<{
  agentTokens: {
    insertToken: typeof insertToken;
    markRevoked: typeof markRevoked;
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

async function resolveSessionUser(ctx: QueryCtx, token: string, now = Date.now()) {
  const session = await findSession(ctx, token);
  const userId = session && session.expiresAt > now
    ? session.userId : await getValidTestSessionUser(ctx, token);
  const user = userId && await ctx.db.get(userId);
  if (!user) throw new UserFacingError("Your session has expired. Sign in with Discord again to continue.");
  return user;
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

export const getMyAccess = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) return { canAccess: false, canConfigure: false, allowedRoles: [...DEFAULT_AGENT_ACCESS_ROLES] };
    const role = await ctx.db.get(user.roleId);
    const policy = await readAccessPolicy(ctx);
    const roleName = role?.name;
    return {
      canAccess: hasAgentAccess(policy, user._id, roleName),
      canConfigure: roleName === "league_manager",
      allowedRoles: policy.allowedRoles,
    };
  },
});

export const getAccessPolicy = query({
  args: { sessionToken },
  handler: async (ctx, args) => {
    const user = await resolveSessionUser(ctx, args.sessionToken);
    await requireExactRole(ctx, user._id, ["league_manager"]);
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
    const { userId } = await requireCorrectionActor(ctx, args.sessionToken);
    return ctx.runMutation(mutations.saveAccessPolicy, {
      currentUserId: userId,
      allowedRoles: args.allowedRoles,
      allowedUserIds: args.allowedUserIds,
    });
  },
});

export const saveAccessPolicy = internalMutation({
  args: {
    currentUserId: v.id("users"),
    allowedRoles: v.array(roleValidator),
    allowedUserIds: v.array(v.id("users")),
  },
  handler: async (ctx, args) => {
    await requireExactRole(ctx, args.currentUserId, ["league_manager"]);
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
        updatedByUserId: args.currentUserId,
      });
    } else {
      await ctx.db.insert("agentAccessSettings", {
        key: "default",
        allowedRoles,
        allowedUserIds: uniqueUserIds,
        updatedAt,
        updatedByUserId: args.currentUserId,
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
    const { userId } = await requireCorrectionActor(ctx, args.sessionToken);
    const name = args.name.trim();
    if (!name || name.length > 80) throw new UserFacingError("Token names must be 1 to 80 characters long.");
    const { expiresInDays } = args;
    if (expiresInDays !== undefined && (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 365)) {
      throw new UserFacingError("Expiration must be a whole number of days from 1 to 365.");
    }
    const scopes = validateRequestedScopes(args.scopes);
    const token = generateAgentToken();
    const tokenPrefix = getAgentTokenPrefix(token);
    const result = await ctx.runMutation(mutations.insertToken, {
      currentUserId: userId, name, requestedRoleScope: args.roleScope, scopes, expiresInDays,
      tokenHash: await hashAgentToken(token), tokenPrefix,
    });
    return { ...result, token, tokenPrefix, name, mode: AGENT_TOKEN_MODE };
  },
});

export const insertToken = internalMutation({
  args: {
    currentUserId: v.id("users"), name: v.string(), requestedRoleScope: v.optional(roleValidator),
    scopes: v.array(v.string()), expiresInDays: v.optional(v.number()),
    tokenHash: v.string(), tokenPrefix: v.string(),
  },
  handler: async (ctx, args) => {
    const role = await assertAgentAccess(ctx, args.currentUserId);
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
    const expiresAt = args.expiresInDays === undefined ? undefined : createdAt + args.expiresInDays * 86_400_000;
    const tokenId = await ctx.db.insert("agentTokens", {
      name: args.name, tokenHash: args.tokenHash, tokenPrefix: args.tokenPrefix,
      createdByUserId: args.currentUserId, mode: AGENT_TOKEN_MODE, roleScope, scopes, createdAt, expiresAt,
    });
    return { tokenId, createdAt, expiresAt, roleScope, scopes };
  },
});

export const list = query({
  args: { sessionToken, includeAllForAdmin: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const now = Date.now();
    const user = await resolveSessionUser(ctx, args.sessionToken, now);
    const roleName = await assertAgentAccess(ctx, user._id);
    const query = ctx.db.query("agentTokens");
    const tokens = args.includeAllForAdmin && roleName === "league_manager"
      ? await query.collect()
      : await query.withIndex("by_created_by", q => q.eq("createdByUserId", user._id)).collect();
    const names = new Map([[user._id, user.name]]);
    for (const token of tokens) {
      const id = token.createdByUserId;
      if (!names.has(id)) names.set(id, (await ctx.db.get(id))?.name ?? "Deleted user");
    }
    return tokens.sort((a, b) => b.createdAt - a.createdAt).map(token => ({
      _id: token._id, name: token.name, tokenPrefix: token.tokenPrefix, mode: token.mode,
      roleScope: token.roleScope, scopes: token.scopes, createdByUserId: token.createdByUserId,
      createdByName: names.get(token.createdByUserId)!, createdAt: token.createdAt,
      expiresAt: token.expiresAt, lastUsedAt: token.lastUsedAt, revokedAt: token.revokedAt,
      revokedByUserId: token.revokedByUserId, status: getAgentTokenStatus(token, now),
    }));
  },
});

export const revoke = action({
  args: { sessionToken, tokenId },
  handler: async (ctx, args) => {
    const { userId } = await requireCorrectionActor(ctx, args.sessionToken);
    return ctx.runMutation(mutations.markRevoked, { currentUserId: userId, tokenId: args.tokenId });
  },
});

export const markRevoked = internalMutation({
  args: { currentUserId: v.id("users"), tokenId },
  handler: async (ctx, { currentUserId, tokenId }) => {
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

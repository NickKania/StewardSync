import type { ApiFromModules } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery, query } from "./_generated/server";
import {
  AGENT_READ_SCOPES, AGENT_ROLES, AGENT_SCOPE_DEFINITIONS, AGENT_TOKEN_LAST_USED_THROTTLE_MS,
  AGENT_TOKEN_MODE, generateAgentToken, getAgentTokenPrefix, getAgentTokenStatus, getEffectiveRole,
  hashAgentToken, isAgentRole, isRoleAtLeast, validateRequestedScopes, type AgentReadScope,
} from "./lib/agentTokens";
import { getCurrentUserRole, requireExactRole, requireRole } from "./lib/auth";
import { requireCorrectionActor } from "./lib/discordAuth";
import { UserFacingError } from "./lib/errors";
import { getValidTestSessionUser } from "./lib/testMode";
import { findSession } from "./lib/userSessions";

const AGENT_TOKEN_MANAGEMENT_ROLES = ["head_steward", "event_manager", "league_manager"] as const;
const roleValidator = v.union(...AGENT_ROLES.map(role => v.literal(role)));
const sessionToken = v.string();
const tokenId = v.id("agentTokens");

// Derive references from the mutations without circularity through generated `internal`.
type TokenApi = ApiFromModules<{
  agentTokens: { insertToken: typeof insertToken; markRevoked: typeof markRevoked };
}>;
const mutations: TokenApi["agentTokens"] = (internal as unknown as TokenApi).agentTokens;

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
    await requireExactRole(ctx, args.currentUserId, AGENT_TOKEN_MANAGEMENT_ROLES);
    const role = await getCurrentUserRole(ctx, args.currentUserId);
    if (!isAgentRole(role)) throw new UserFacingError("Invalid account role.");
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
    const session = await findSession(ctx, args.sessionToken);
    const userId = session && session.expiresAt > now
      ? session.userId : await getValidTestSessionUser(ctx, args.sessionToken);
    const user = userId && await ctx.db.get(userId);
    if (!user) throw new UserFacingError("Your session has expired. Sign in with Discord again to continue.");
    await requireExactRole(ctx, user._id, AGENT_TOKEN_MANAGEMENT_ROLES);
    const role = await ctx.db.get(user.roleId);
    const query = ctx.db.query("agentTokens");
    const tokens = args.includeAllForAdmin && role?.name === "league_manager"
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
      await requireExactRole(ctx, currentUserId, AGENT_TOKEN_MANAGEMENT_ROLES);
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
    const effectiveRole = role && getEffectiveRole(token.roleScope, role.name);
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

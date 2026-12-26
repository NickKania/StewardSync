import { UserFacingError } from "./errors";
import { hashToken } from "./userSessions";

export const AGENT_TOKEN_PREFIX = "ss_mcp_";
export const AGENT_TOKEN_MODE = "read_only" as const;
export type AgentTokenMode = typeof AGENT_TOKEN_MODE;
export const AGENT_TOKEN_LAST_USED_THROTTLE_MS = 60_000;
/** Maximum lifetime for an MCP credential, including credentials issued before expiry was mandatory. */
export const AGENT_TOKEN_MAX_TTL_DAYS = 365;
export const AGENT_TOKEN_MAX_TTL_MS = AGENT_TOKEN_MAX_TTL_DAYS * 86_400_000;
export const AGENT_TOKEN_DEFAULT_TTL_DAYS = 90;

export const AGENT_ROLES = ["driver", "steward", "head_steward", "event_manager", "league_manager"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];
export const DEFAULT_AGENT_ACCESS_ROLES: readonly AgentRole[] = ["head_steward", "event_manager", "league_manager"];

export interface AgentAccessPolicy {
  allowedRoles: readonly AgentRole[];
  allowedUserIds: readonly string[];
}

export const AGENT_READ_SCOPES = [
  "read:series", "read:events", "read:drivers", "read:reports",
  "read:reviews", "read:statistics", "read:race_ban_reviews", "read:users",
] as const;
export type AgentReadScope = (typeof AGENT_READ_SCOPES)[number];

export interface AgentScopeDefinition {
  scope: AgentReadScope;
  label: string;
  description: string;
  minRole: AgentRole;
}

export const AGENT_SCOPE_DEFINITIONS: readonly AgentScopeDefinition[] = [
  { scope: "read:series", label: "Series", description: "View racing series and their details.", minRole: "driver" },
  { scope: "read:events", label: "Events", description: "View event schedules and races.", minRole: "driver" },
  { scope: "read:drivers", label: "Drivers", description: "View driver profiles and classifications.", minRole: "driver" },
  { scope: "read:reports", label: "Reports", description: "View incident reports available to your role.", minRole: "driver" },
  { scope: "read:reviews", label: "Reviews", description: "Read steward assessments of incidents.", minRole: "steward" },
  { scope: "read:statistics", label: "Statistics", description: "View incident and steward statistics.", minRole: "steward" },
  { scope: "read:race_ban_reviews", label: "Race ban reviews", description: "View race ban reviews available to your role.", minRole: "driver" },
  { scope: "read:users", label: "Users", description: "View user profiles and roles.", minRole: "steward" },
];

export interface AgentAuthContext {
  tokenId: string;
  tokenName: string;
  userId: string;
  effectiveRole: AgentRole;
  scopes: AgentReadScope[];
  mode: AgentTokenMode;
}

export function generateAgentToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return AGENT_TOKEN_PREFIX + Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function getAgentTokenPrefix(token: string): string {
  return token.slice(0, 15);
}

export function isValidAgentTokenFormat(token: string): boolean {
  return /^ss_mcp_[0-9a-f]{64}$/.test(token);
}

export function hashAgentToken(token: string): Promise<string> {
  return hashToken(token);
}

export function isAgentRole(value: string): value is AgentRole {
  return AGENT_ROLES.some(role => role === value);
}

export function isRoleAtLeast(role: AgentRole, minimumRole: AgentRole): boolean {
  return AGENT_ROLES.indexOf(role) >= AGENT_ROLES.indexOf(minimumRole);
}

export function getEffectiveRole(tokenRoleScope: AgentRole, currentUserRole: string): AgentRole | null {
  if (!isAgentRole(currentUserRole)) return null;
  return isRoleAtLeast(currentUserRole, tokenRoleScope) ? tokenRoleScope : currentUserRole;
}

export function validateRequestedScopes(scopes: readonly string[]): AgentReadScope[] {
  const result = new Set<AgentReadScope>();
  for (const value of scopes) {
    const scope = AGENT_READ_SCOPES.find(candidate => candidate === value.trim());
    if (!scope) throw new UserFacingError("Only supported read scopes are allowed.");
    result.add(scope);
  }
  if (!result.size) throw new UserFacingError("Select at least one read scope.");
  return [...result];
}

export function hasScopeAndRole(
  auth: Pick<AgentAuthContext, "effectiveRole" | "scopes">,
  requiredScope: AgentReadScope | null,
  minRole?: AgentRole,
): boolean {
  if (minRole && !isRoleAtLeast(auth.effectiveRole, minRole)) return false;
  if (requiredScope === null) return true;
  const definition = AGENT_SCOPE_DEFINITIONS.find(item => item.scope === requiredScope);
  return !!definition && isRoleAtLeast(auth.effectiveRole, definition.minRole) && auth.scopes.includes(requiredScope);
}

export function getAgentTokenStatus(
  token: { revokedAt?: number; expiresAt?: number; createdAt?: number },
  now = Date.now(),
): "active" | "expired" | "revoked" {
  if (token.revokedAt !== undefined) return "revoked";
  return getAgentTokenExpiresAt(token) <= now ? "expired" : "active";
}

/**
 * Return the effective expiration for a token. Older rows may have no
 * expiresAt, so they are bounded from their creation time for compatibility.
 */
export function getAgentTokenExpiresAt(
  token: { createdAt?: number; expiresAt?: number },
): number {
  const createdAt = typeof token.createdAt === "number" && Number.isFinite(token.createdAt)
    ? token.createdAt
    : 0;
  const boundedAt = createdAt + AGENT_TOKEN_MAX_TTL_MS;
  if (typeof token.expiresAt !== "number" || !Number.isFinite(token.expiresAt)) return boundedAt;
  return Math.min(token.expiresAt, boundedAt);
}

export function normalizeAllowedAgentRoles(roles: readonly string[]): AgentRole[] {
  const selected = new Set<AgentRole>(["league_manager"]);
  for (const role of roles) {
    if (!isAgentRole(role)) {
      throw new UserFacingError(`Unsupported role: ${role}`);
    }
    selected.add(role);
  }
  return AGENT_ROLES.filter(role => selected.has(role));
}

export function hasAgentAccess(
  policy: AgentAccessPolicy,
  userId: string,
  roleName: string | undefined,
): boolean {
  if (!roleName || !isAgentRole(roleName)) return false;
  if (roleName === "league_manager") return true;
  if (policy.allowedRoles.includes(roleName)) return true;
  return policy.allowedUserIds.includes(userId);
}

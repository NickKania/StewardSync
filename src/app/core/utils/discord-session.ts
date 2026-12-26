export const DISCORD_SESSION_KEY = "steward_sync_discord_session";

type SessionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function normalizeDeploymentScope(convexUrl: string | undefined): string | null {
  const trimmed = convexUrl?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin.toLowerCase()}${path}`;
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}

export function getDiscordSessionKey(convexUrl?: string): string {
  const scope = normalizeDeploymentScope(convexUrl);
  return scope ? `${DISCORD_SESSION_KEY}:${scope}` : DISCORD_SESSION_KEY;
}

/** Only the loopback fixture bridge may restore a token from tab storage. */
export function storeDiscordSession(
  storage: SessionStorage,
  userId: string,
  accessToken: string,
  expiresInSeconds: number,
  now = Date.now(),
  storageKey = DISCORD_SESSION_KEY,
): void {
  if (!accessToken.startsWith("test-mode-session:") || !Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
    throw new Error("Invalid fixture session");
  }
  storage.setItem(storageKey, JSON.stringify({
    userId,
    accessToken,
    expiresAt: now + expiresInSeconds * 1000,
  }));
}

export function readDiscordAccessToken(
  storage: SessionStorage,
  userId: string | null,
  now = Date.now(),
  storageKey = DISCORD_SESSION_KEY,
): string | null {
  const token = parseAccessToken(storage.getItem(storageKey), userId, now);
  if (!token) storage.removeItem(storageKey);
  return token;
}

function parseAccessToken(raw: string | null, userId: string | null, now: number): string | null {
  if (!raw || !userId) return null;
  try {
    const session: unknown = JSON.parse(raw);
    if (
      session && typeof session === "object" &&
      "userId" in session && session.userId === userId &&
      "accessToken" in session && typeof session.accessToken === "string" && session.accessToken.startsWith("test-mode-session:") &&
      "expiresAt" in session && typeof session.expiresAt === "number" &&
      Number.isFinite(session.expiresAt) && session.expiresAt > now
    ) {
      return session.accessToken;
    }
  } catch {
    // A malformed credential is treated as expired.
  }
  return null;
}

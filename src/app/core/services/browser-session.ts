import type { Id } from '@convex/_generated/dataModel';

export interface BrowserSession {
  userId: Id<'users'>;
  sessionId: Id<'userSessions'>;
  sessionToken: string;
  expiresAt: number;
  deviceExpiresAt: number;
}

export async function requestSession(operation: 'login' | 'restore' | 'refresh' | 'logout', discordAccessToken?: string, idle = false): Promise<BrowserSession | null> {
  const response = await fetch('/api/session', {
    method: 'POST',
    credentials: 'same-origin',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-StewardSync': 'session' },
    body: JSON.stringify(operation === 'restore'
      ? { operation: 'refresh', restore: true }
      : { operation, discordAccessToken, idle }),
    signal: AbortSignal.timeout(15_000),
  });
  if (operation === 'restore' && response.status === 204) return null;
  if (response.status === 401 && (operation === 'refresh' || operation === 'restore')) return null;
  if (!response.ok) throw new Error('Unable to verify your session. Please try again.');
  if (operation === 'logout') return null;
  const session: BrowserSession = await response.json();
  if (!session.sessionToken?.startsWith('ss_sess_v2.') || !session.userId || !session.sessionId ||
      !Number.isFinite(session.expiresAt) || !Number.isFinite(session.deviceExpiresAt) ||
      session.expiresAt > session.deviceExpiresAt) throw new Error('Invalid session response');
  return session;
}

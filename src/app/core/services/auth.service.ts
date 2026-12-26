import { Injectable, signal, computed, inject, type OnDestroy } from "@angular/core";
import { Router } from "@angular/router";
import { requestSession, type BrowserSession } from "./browser-session";
import { IS_LOCAL_TEST_MODE } from "@core/test-mode/test-mode.entry";
import { ConvexService } from "./convex.service";
import { ToastService } from "./toast.service";
import { User, RoleName } from "@core/models";
import { Id } from "@convex/_generated/dataModel";
import { environment } from "../../../environments/environment";
import { appRuntimeConfig } from '@core/config/runtime-config';
import { getDiscordSessionKey, normalizeDeploymentScope, readDiscordAccessToken, storeDiscordSession } from '@core/utils/discord-session';
const DISCORD_STATE_KEY = "steward_sync_discord_state";
const DISCORD_VERIFIER_KEY = "steward_sync_discord_verifier";
const DISCORD_AUTH_SUCCESS = "discord-auth-success";
const DISCORD_AUTH_ERROR = "discord-auth-error";
const SIGN_OUT_EVENT_KEY = "steward_sync_sign_out";
const LEGACY_STORAGE_PREFIXES = [
  "steward_sync_user",
  "steward_sync_discord_session",
  "steward_sync_discord_auth_result",
  DISCORD_STATE_KEY,
  DISCORD_VERIFIER_KEY,
];

const PENDING_LOGOUT = "steward_sync_pending_logout";
const REFRESH_EARLY_MS = 3 * 60_000;

/** Only loopback test fixtures use a stored identity. */
export function getUserStorageKey(convexUrl: string | undefined = appRuntimeConfig.convexUrl): string {
  const scope = normalizeDeploymentScope(convexUrl);
  return scope ? `steward_sync_user:${scope}` : "steward_sync_user";
}

interface SessionSnapshot {
  user: User | null;
  userId: Id<"users"> | null;
  sessionToken: string | null;
  expiresAt: number | null;
}

export interface SessionInfo {
  _id: Id<"userSessions">;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  current: boolean;
}

interface DiscordTokenResponse {
  access_token: string;
  expires_in: number;
  token_type?: string;
  scope?: string;
}

@Injectable({
  providedIn: "root",
})
export class AuthService implements OnDestroy {
  private convex = inject(ConvexService);
  private router = inject(Router);
  private readonly toast = inject(ToastService);

  private initialization?: Promise<void>;

  private _user = signal<User | null>(null);
  private _isLoading = signal(true);
  private _userId = signal<Id<"users"> | null>(null);
  private readonly _sessionVersion = signal(0);
  // Unlike sessionVersion, this also changes on a silent token refresh.
  private readonly _credentialVersion = signal(0);
  readonly credentialVersion = this._credentialVersion.asReadonly();
  private _authEpoch = 0;
  private _externalAuthEpoch = 0;

  readonly user = this._user.asReadonly();
  readonly isLoading = this._isLoading.asReadonly();
  readonly sessionVersion = this._sessionVersion.asReadonly();
  readonly isAuthenticated = computed(() => this._user() !== null);
  readonly userRole = computed(
    () => this._user()?.role?.name as RoleName | undefined,
  );

  private activeSession: { token: string; expiresAt: number; deviceId?: string } | null = null;
  private refreshing = false;
  private lastInteraction = Date.now();
  private readonly resume = () => {
    this.lastInteraction = Date.now();
    const session = this.activeSession;
    if (session?.deviceId && session.expiresAt - Date.now() <= REFRESH_EARLY_MS) {
      void this.renew(session.deviceId);
    }
  };
  private sessionWarningTimer: ReturnType<typeof setTimeout> | undefined;
  private sessionExpiryTimer: ReturnType<typeof setTimeout> | undefined;
  private sessionSubscription?: { unsubscribe: () => void };

  constructor() {
    if (typeof window !== "undefined") {
      window.addEventListener("storage", this.handleStorageEvent);
      window.addEventListener("focus", this.resume);
      window.addEventListener("pointerdown", this.resume);
      window.addEventListener("keydown", this.resume);
      window.addEventListener("online", this.resume);
    }
  }

  ngOnDestroy(): void {
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", this.handleStorageEvent);
      window.removeEventListener("focus", this.resume);
      window.removeEventListener("pointerdown", this.resume);
      window.removeEventListener("keydown", this.resume);
      window.removeEventListener("online", this.resume);
    }
    if (this.sessionExpiryTimer) clearTimeout(this.sessionExpiryTimer);
    if (this.sessionWarningTimer) clearTimeout(this.sessionWarningTimer);
    this.sessionSubscription?.unsubscribe();
  }

  private readonly handleStorageEvent = (event: StorageEvent): void => {
    if (event.key !== SIGN_OUT_EVENT_KEY || !event.newValue || !this._userId()) return;
    let userId: string | undefined;
    try {
      const payload: unknown = JSON.parse(event.newValue);
      if (payload && typeof payload === "object" && "userId" in payload && typeof payload.userId === "string") {
        userId = payload.userId;
      }
    } catch {
      return;
    }
    if (userId === this._userId()) {
      this.clearSession({ broadcast: false, revoke: false });
    }
  };

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    timeoutMessage: string,
  ): Promise<T> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error(timeoutMessage));
      }, timeoutMs);
    });

    try {
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }
  }

  initialize(): Promise<void> {
    return this.whenInitialized();
  }

  whenInitialized(): Promise<void> {
    if (!this.initialization) {
      this.initialization = this.restoreSession()
        .catch(() => {
          this.initialization = undefined;
        })
        .finally(() => {
          this._isLoading.set(false);
        });
    }
    return this.initialization;
  }

  private logoutPending(): boolean {
    try { return !!localStorage.getItem(PENDING_LOGOUT); }
    catch { return false; }
  }

  private setLogoutPending(value: boolean): void {
    try {
      if (value) localStorage.setItem(PENDING_LOGOUT, "true");
      else localStorage.removeItem(PENDING_LOGOUT);
    } catch {
      // Cookie revocation must still run if the browser blocks local storage.
    }
  }

  private async restoreSession(): Promise<void> {
    const restoreEpoch = this._authEpoch;
    const fixture = await this.restoreLocalFixtureSession(restoreEpoch);
    if (fixture || restoreEpoch !== this._authEpoch) return;
    this.clearLegacyBrowserCredentials();
    if (IS_LOCAL_TEST_MODE || typeof window === "undefined" || !window.location ||
        window.location.pathname === "/auth/callback") return;
    if (this.logoutPending()) {
      await requestSession("logout");
      this.setLogoutPending(false);
      return;
    }
    const session = await requestSession("refresh");
    if (session && restoreEpoch === this._authEpoch) await this.acceptSession(session, restoreEpoch);
  }

  private async acceptSession(session: BrowserSession, epoch: number): Promise<void> {
    const user = await this.convex.query(this.convex.api.auth.getSessionUser, { sessionToken: session.sessionToken });
    if (epoch !== this._authEpoch || !user || user._id !== session.userId) {
      throw new Error("Unable to restore Discord sign-in");
    }
    this._authEpoch += 1;
    this.setActiveSession(user as User, session.sessionToken, session.expiresAt, session);
  }

  private async renew(deviceId: string): Promise<void> {
    if (this.refreshing || this.activeSession?.deviceId !== deviceId) return;
    if (this.logoutPending()) {
      this.clearSession({ broadcast: false, revoke: false });
      return;
    }
    this.refreshing = true;
    const epoch = this._authEpoch;
    try {
      const session = await requestSession("refresh", undefined, Date.now() - this.lastInteraction >= 15 * 60_000);
      if (epoch !== this._authEpoch) return;
      if (!session || session.sessionId !== deviceId || session.userId !== this._userId()) {
        this.clearSession({ broadcast: false, revoke: false });
        return;
      }
      this.setActiveSession(this._user()!, session.sessionToken, session.expiresAt, session, true);
    } catch {
      // Keep drafts mounted through a temporary network outage. The backend
      // rejects expired access tokens even when the browser is offline.
      if (epoch === this._authEpoch) {
        if (this.sessionExpiryTimer) clearTimeout(this.sessionExpiryTimer);
        this.sessionExpiryTimer = setTimeout(() => void this.renew(deviceId), 30_000);
      }
    } finally {
      this.refreshing = false;
    }
  }

  private async restoreLocalFixtureSession(restoreEpoch: number): Promise<boolean> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(appRuntimeConfig.convexUrl);
    } catch {
      return false;
    }
    if (parsedUrl.protocol !== "http:" ||
        !["localhost", "127.0.0.1", "[::1]"].includes(parsedUrl.hostname)) return false;

    const userKey = getUserStorageKey(appRuntimeConfig.convexUrl);
    const sessionKey = getDiscordSessionKey(appRuntimeConfig.convexUrl);
    const userId = sessionStorage.getItem(userKey);
    const raw = sessionStorage.getItem(sessionKey);
    const token = readDiscordAccessToken(sessionStorage, userId, Date.now(), sessionKey);
    if (!userId || !raw || !token || !token.startsWith("test-mode-session:")) return false;
    let expiresAt: number;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || !("expiresAt" in parsed) ||
          typeof parsed.expiresAt !== "number" || !Number.isFinite(parsed.expiresAt)) return false;
      expiresAt = parsed.expiresAt;
    } catch {
      return false;
    }
    const user = await this.convex.query(this.convex.api.auth.getSessionUser, { sessionToken: token }).catch(() => null);
    if (restoreEpoch !== this._authEpoch) return false;
    if (!user || user._id !== userId || expiresAt <= Date.now()) return false;
    this.clearLegacyBrowserCredentials();
    sessionStorage.setItem(userKey, userId);
    sessionStorage.setItem(sessionKey, raw);
    this._authEpoch += 1;
    this.setActiveSession(user as User, token, expiresAt);
    return true;
  }

  private setActiveSession(user: User, sessionToken: string, expiresAt: number, device?: BrowserSession, renewing = false): void {
    this.sessionSubscription?.unsubscribe();
    this.sessionSubscription = undefined;
    if (this.sessionExpiryTimer) clearTimeout(this.sessionExpiryTimer);
    if (this.sessionWarningTimer) clearTimeout(this.sessionWarningTimer);
    this.activeSession = { token: sessionToken, expiresAt, deviceId: device?.sessionId };
    this._credentialVersion.update(version => version + 1);
    this._user.set(user);
    this._userId.set(user._id);
    if (renewing) this.convex.refreshSessionToken(sessionToken);
    else this.convex.setSessionToken(sessionToken);
    const refresh = device && device.deviceExpiresAt - expiresAt > 1000;
    if (device && !refresh) {
      this.sessionWarningTimer = setTimeout(() => {
        this.toast.warning("Your sign-in expires soon. Save your work before signing in again.", 20_000);
      }, Math.max(0, expiresAt - Date.now() - 120_000));
    }
    this.sessionExpiryTimer = setTimeout(() => {
      if (this.activeSession?.token !== sessionToken) return;
      if (device && refresh) void this.renew(device.sessionId);
      else this.clearSession({ broadcast: false, revoke: false });
    }, Math.max(1000, expiresAt - Date.now() - (refresh ? REFRESH_EARLY_MS : 0)));
    this.sessionSubscription = this.convex.createReactiveQuery(
      this.convex.api.auth.getSessionUser,
      {},
      (current) => {
        if (current === null && this.activeSession?.token === sessionToken) {
          if (device && refresh && Date.now() >= expiresAt) void this.renew(device.sessionId);
          else this.clearSession({ broadcast: false, revoke: false });
        }
      },
    );
  }

  private clearLegacyBrowserCredentials(): void {
    try {
      for (const storage of [localStorage, sessionStorage]) {
        for (let index = storage.length - 1; index >= 0; index -= 1) {
          const key = storage.key(index);
          if (key && LEGACY_STORAGE_PREFIXES.some(prefix => key === prefix || key.startsWith(`${prefix}:`))) {
            storage.removeItem(key);
          }
        }
      }
    } catch {
      // Storage can be unavailable in privacy-restricted browser contexts.
    }
  }

  private async revoke(sessionToken: string): Promise<void> {
    if (!sessionToken.startsWith("ss_sess_")) return;
    await this.convex.mutation(this.convex.api.auth.revokeSession, { sessionToken });
  }

  async loginWithDiscord(options?: { reconnect?: boolean }): Promise<void> {
    const previousUserId = this._userId();
    const clientId = environment.discordClientId || appRuntimeConfig.discordClientId;
    if (!clientId) {
      throw new Error("Discord client ID not configured");
    }

    const loginEpoch = ++this._authEpoch;
    const redirectUri = `${window.location.origin}/auth/callback`;
    const state = this.generateRandomString(32);
    const codeVerifier = this.generateRandomString(64);
    const codeChallenge = await this.generateCodeChallenge(codeVerifier);

    const authUrl = new URL("https://discord.com/api/oauth2/authorize");
    authUrl.search = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: "identify",
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    }).toString();

    const popup = window.open(
      authUrl.toString(),
      "discord_oauth",
      "width=500,height=700,menubar=no,location=no,resizable=no,scrollbars=yes,status=no",
    );

    if (!popup) {
      throw new Error("Failed to open Discord login window");
    }

    const { code, state: returnedState } = await new Promise<{
      code: string;
      state: string;
    }>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        popup.close();
        reject(new Error("Discord login timed out. Please try again."));
      }, 5 * 60_000);

      const popupPoll = setInterval(() => {
        try {
          if (popup.closed) {
            cleanup();
            reject(new Error("Discord login window closed"));
            return;
          }

          const callbackUrl = new URL(popup.location.href);
          const expectedUrl = new URL(redirectUri);
          if (callbackUrl.origin !== expectedUrl.origin ||
              callbackUrl.pathname !== expectedUrl.pathname) return;

          const code = callbackUrl.searchParams.get("code");
          const state = callbackUrl.searchParams.get("state");
          const error = callbackUrl.searchParams.get("error");
          const errorDescription = callbackUrl.searchParams.get(
            "error_description",
          );

          cleanup();
          popup.close();

          if (error) {
            reject(new Error(errorDescription || error));
            return;
          }

          if (!code) {
            reject(new Error("No authorization code received"));
            return;
          }

          resolve({ code, state: state ?? "" });
        } catch {
          // Cross-origin while on Discord domain; ignore until redirected back.
        }
      }, 250);

      const cleanup = () => {
        window.removeEventListener("message", handleMessage);
        clearTimeout(timeout);
        clearInterval(popupPoll);
      };

      const handleMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        if (event.source !== popup) return;
        const data = event.data || {};

        if (data.type === DISCORD_AUTH_SUCCESS && data.code) {
          cleanup();
          resolve({ code: data.code, state: data.state });
        }

        if (data.type === DISCORD_AUTH_ERROR) {
          cleanup();
          reject(new Error(data.error || "Discord authentication failed"));
        }
      };

      window.addEventListener("message", handleMessage);
    });

    if (state !== returnedState || loginEpoch !== this._authEpoch) {
      throw new Error("Discord login state mismatch");
    }

    // PKCE state and verifier live only in this invocation, including on cancellation.
    const tokenData = await this.exchangeDiscordCodeForToken(code, codeVerifier, redirectUri, clientId);
    if (loginEpoch !== this._authEpoch) throw new Error("Sign-in was cancelled");
    const session = await requestSession("login", tokenData.access_token);
    if (!session) throw new Error("Unable to establish browser session");
    try {
      await this.acceptSession(session, loginEpoch);
    } catch (error) {
      void this.revoke(session.sessionToken).catch(() => undefined);
      throw error;
    }
    this.setLogoutPending(false);
    this._externalAuthEpoch += 1;
    this.bumpSessionVersion();
    if (!options?.reconnect || previousUserId !== session.userId) {
      this.router.navigate(["/"]);
    }
  }

  async logout(): Promise<boolean> {
    const token = this.activeSession?.token;
    const persistent = !!this.activeSession?.deviceId;
    // Clear the view immediately even if the connection is offline.
    this.clearSession({ revoke: false });
    if (!token) return true;
    try {
      if (persistent) {
        this.setLogoutPending(true);
        await requestSession("logout");
        this.setLogoutPending(false);
      } else {
        await this.withTimeout(this.revoke(token), 10_000, "Session revocation timed out");
      }
      return true;
    } catch {
      return false;
    }
  }

  async listSessions(): Promise<SessionInfo[]> {
    this.requireSessionToken();
    return this.convex.query(this.convex.api.auth.listSessions, {});
  }

  async revokeOtherSession(sessionId: Id<"userSessions">): Promise<boolean> {
    try {
      this.requireSessionToken();
      await this.convex.mutation(this.convex.api.auth.revokeOtherSession, { sessionId });
      return true;
    } catch {
      return false;
    }
  }

  async revokeAllSessions(): Promise<boolean> {
    try {
      const token = this.requireSessionToken();
      await this.withTimeout(
        this.convex.mutation(this.convex.api.auth.revokeAllSessions, { sessionToken: token }),
        10_000, "Session revocation timed out",
      );
      if (this.activeSession?.token === token) this.clearSession({ revoke: false });
      return true;
    } catch {
      return false;
    }
  }

  getAuthEpoch(): number {
    return this._authEpoch;
  }

  getExternalAuthEpoch(): number {
    return this._externalAuthEpoch;
  }

  captureSessionSnapshot(): SessionSnapshot {
    return {
      user: this._user(),
      userId: this._userId(),
      sessionToken: this.activeSession?.token ?? null,
      expiresAt: this.activeSession?.expiresAt ?? null,
    };
  }

  restoreSessionSnapshot(snapshot: SessionSnapshot): void {
    this._authEpoch += 1;
    this.sessionSubscription?.unsubscribe();
    this.sessionSubscription = undefined;
    if (this.sessionExpiryTimer) clearTimeout(this.sessionExpiryTimer);
    if (this.sessionWarningTimer) clearTimeout(this.sessionWarningTimer);
    this.sessionExpiryTimer = undefined;
    if (snapshot.user && snapshot.sessionToken && snapshot.expiresAt && snapshot.expiresAt > Date.now()) {
      if (snapshot.sessionToken.startsWith("test-mode-session:")) {
        const now = Date.now();
        const expiresInSeconds = (snapshot.expiresAt - now) / 1000;
        storeDiscordSession(
          sessionStorage,
          snapshot.user._id,
          snapshot.sessionToken,
          expiresInSeconds,
          now,
          getDiscordSessionKey(appRuntimeConfig.convexUrl),
        );
        sessionStorage.setItem(getUserStorageKey(appRuntimeConfig.convexUrl), snapshot.user._id);
      }
      this.setActiveSession(snapshot.user, snapshot.sessionToken, snapshot.expiresAt);
      return;
    }
    this.activeSession = null;
    this.convex.setSessionToken(null);
    this._user.set(null);
    this._userId.set(null);
  }

  setTestSession(
    user: User,
    sessionToken: string,
    expiresInSeconds: number,
    options?: { bumpVersion?: boolean },
  ): void {
    this._authEpoch += 1;
    this.clearDiscordSession({ revoke: false });
    const now = Date.now();
    if (sessionToken.startsWith("test-mode-session:")) {
      storeDiscordSession(
        sessionStorage,
        user._id,
        sessionToken,
        expiresInSeconds,
        now,
        getDiscordSessionKey(appRuntimeConfig.convexUrl),
      );
      sessionStorage.setItem(getUserStorageKey(appRuntimeConfig.convexUrl), user._id);
    }
    this.setActiveSession(user, sessionToken, now + expiresInSeconds * 1000);
    if (options?.bumpVersion !== false) this.bumpSessionVersion();
  }

  bumpSessionVersion(): void {
    this._sessionVersion.update((version) => version + 1);
  }

  clearDiscordSession(options?: { revoke?: boolean }): void {
    const token = this.activeSession?.token;
    this.sessionSubscription?.unsubscribe();
    this.sessionSubscription = undefined;
    if (this.sessionExpiryTimer) clearTimeout(this.sessionExpiryTimer);
    if (this.sessionWarningTimer) clearTimeout(this.sessionWarningTimer);
    this.sessionExpiryTimer = undefined;
    this.activeSession = null;
    this.convex.setSessionToken(null);
    this.clearLegacyBrowserCredentials();
    if (options?.revoke !== false && token) void this.revoke(token).catch(() => console.warn("Session revocation failed"));
  }

  clearSession(options?: { navigateToLogin?: boolean; revoke?: boolean; broadcast?: boolean }): void {
    const signedOutUserId = this._userId();
    this._authEpoch += 1;
    this._externalAuthEpoch += 1;
    this.clearDiscordSession({ revoke: options?.revoke });
    this._user.set(null);
    this._userId.set(null);
    this.bumpSessionVersion();
    if (signedOutUserId && options?.broadcast !== false && typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(SIGN_OUT_EVENT_KEY, JSON.stringify({ userId: signedOutUserId, nonce: crypto.randomUUID() }));
        localStorage.removeItem(SIGN_OUT_EVENT_KEY);
      } catch {
        // Cross-tab synchronization is best effort when storage is unavailable.
      }
    }
    if (options?.navigateToLogin !== false) void this.router.navigate(["/login"]);
  }

  requireSessionToken(): string {
    const session = this.activeSession;
    if (!session || session.expiresAt <= Date.now()) {
      throw new Error("Your verified session expired. Please sign in with Discord again.");
    }
    return session.token;
  }

  getUserId(): Id<"users"> | null {
    return this._userId();
  }

  requireUserId(): Id<"users"> {
    const userId = this._userId();
    if (!userId) {
      throw new Error("Session expired. Please log in again.");
    }
    return userId;
  }

  hasRole(...roles: RoleName[]): boolean {
    const currentRole = this.userRole();
    return currentRole ? roles.includes(currentRole) : false;
  }

  hasMinimumRole(minimumRole: RoleName): boolean {
    const roleHierarchy: RoleName[] = [
      "driver",
      "steward",
      "head_steward",
      "event_manager",
      "league_manager",
    ];
    const currentRole = this.userRole();

    if (!currentRole) return false;

    const currentIndex = roleHierarchy.indexOf(currentRole);
    const requiredIndex = roleHierarchy.indexOf(minimumRole);

    return currentIndex >= requiredIndex;
  }

  private generateRandomString(length: number): string {
    const charset =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    const values = new Uint8Array(length);
    crypto.getRandomValues(values);
    return Array.from(values)
      .map((value) => charset[value % charset.length])
      .join("");
  }

  private async generateCodeChallenge(verifier: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(verifier);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return this.base64UrlEncode(new Uint8Array(digest));
  }

  private base64UrlEncode(data: Uint8Array): string {
    let binary = "";
    data.forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    return btoa(binary)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  private async exchangeDiscordCodeForToken(
    code: string,
    codeVerifier: string,
    redirectUri: string,
    clientId: string,
  ): Promise<DiscordTokenResponse> {
    const response = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
    });

    if (!response.ok) {
      throw new Error(
        `Failed to exchange code for token (status ${response.status})`,
      );
    }

    return response.json();
  }
}

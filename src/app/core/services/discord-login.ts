const DISCORD_AUTH_SUCCESS = "discord-auth-success";
const DISCORD_AUTH_ERROR = "discord-auth-error";
const LOGIN_TIMEOUT = 5 * 60_000;
const REDIRECT_KEY = "steward_sync_pending_discord_redirect";
export const REDIRECT_PREFIX = "redirect.";

export function clearDiscordRedirect(): void {
  try { sessionStorage.removeItem(REDIRECT_KEY); }
  catch { /* Storage may be disabled. Popup login still works. */ }
}

export async function beginDiscordLogin(clientId: string, redirectUri: string) {
  clearDiscordRedirect();
  // Open during the click, before awaiting the PKCE digest can lose user activation.
  let popup: Window | null = null;
  try {
    popup = window.open(
      "about:blank", "_blank",
      "width=500,height=700,menubar=no,location=no,resizable=no,scrollbars=yes,status=no",
    );
  } catch {
    // Some embedded browsers throw instead of returning null for a blocked popup.
  }

  try {
    const state = (popup ? "" : REDIRECT_PREFIX) + generateRandomString(32);
    const codeVerifier = generateRandomString(64);
    const authUrl = new URL("https://discord.com/api/oauth2/authorize");
    authUrl.search = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: "identify",
      state,
      code_challenge: await generateCodeChallenge(codeVerifier),
      code_challenge_method: "S256",
    }).toString();

    if (!popup) {
      // Only the redirect flow crosses a page load. Never persist a code or token.
      try {
        sessionStorage.setItem(REDIRECT_KEY, JSON.stringify({
          state, codeVerifier, clientId, expiresAt: Date.now() + LOGIN_TIMEOUT,
        }));
      } catch {
        throw new Error("Allow popups for StewardSync or open it in your browser to sign in with Discord.");
      }
      window.location.assign(authUrl.href);
      return null;
    }

    popup.location.replace(authUrl.href);
    const result = await waitForCallback(popup, redirectUri);
    if (result.state !== state) throw new Error("Discord login state mismatch");
    return { code: result.code, codeVerifier };
  } catch (error) {
    popup?.close();
    if (!popup) clearDiscordRedirect();
    throw error;
  }
}

export function consumeDiscordRedirect(state: string | undefined, clientId: string): string {
  const invalid = new Error("Discord login expired or could not be verified. Please sign in again.");
  let pending: Record<string, unknown> | null;
  try {
    const raw = sessionStorage.getItem(REDIRECT_KEY);
    sessionStorage.removeItem(REDIRECT_KEY);
    pending = JSON.parse(raw ?? "null");
  } catch {
    throw invalid;
  }
  if (!pending || !state?.startsWith(REDIRECT_PREFIX) ||
      pending["state"] !== state || pending["clientId"] !== clientId) throw invalid;
  const { expiresAt, codeVerifier } = pending;
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= Date.now() ||
      typeof codeVerifier !== "string" || !/^[A-Za-z0-9._~-]{64}$/.test(codeVerifier)) throw invalid;
  return codeVerifier;
}

function waitForCallback(popup: Window, redirectUri: string) {
  return new Promise<{ code: string; state: string }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      popup.close();
      reject(new Error("Discord login timed out. Please try again."));
    }, LOGIN_TIMEOUT);

    const expectedUrl = new URL(redirectUri);
    const popupPoll = setInterval(() => {
      try {
        if (popup.closed) {
          cleanup();
          reject(new Error("Discord login window closed"));
          return;
        }

        const callbackUrl = new URL(popup.location.href);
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
}

function generateRandomString(length: number): string {
  const charset =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const values = new Uint8Array(length);
  crypto.getRandomValues(values);
  return Array.from(values)
    .map((value) => charset[value % charset.length])
    .join("");
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(new Uint8Array(digest));
}

function base64UrlEncode(data: Uint8Array): string {
  let binary = "";
  data.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

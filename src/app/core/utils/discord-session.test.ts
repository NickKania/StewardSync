import { describe, expect, it } from "bun:test";
import { DISCORD_SESSION_KEY, readDiscordAccessToken, storeDiscordSession, storeUserSession, readUserSession, getDiscordSessionKey } from "./discord-session";

function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

describe("Discord correction credentials", () => {
  it("survives reloads in the same tab until OAuth expiry", () => {
    const session = storage();
    storeDiscordSession(session, "user", "oauth-token", 60, 1000);
    expect(readDiscordAccessToken(session, "user", 60999)).toBe("oauth-token");
    expect(readDiscordAccessToken(session, "user", 61000)).toBeNull();
    expect(session.getItem(DISCORD_SESSION_KEY)).toBeNull();
  });

  it("does not reuse credentials when a stored user ID is swapped", () => {
    const session = storage();
    storeDiscordSession(session, "manager", "oauth-token", 60, 0);
    expect(readDiscordAccessToken(session, "attacker", 1000)).toBeNull();
    expect(readDiscordAccessToken(session, "manager", 1000)).toBeNull();
  });

  it("requires real login again for legacy ID-only or malformed sessions", () => {
    for (const content of ["null", "invalid-json", JSON.stringify({ userId: "user" }), JSON.stringify({ userId: "user", accessToken: "token", expiresAt: "tomorrow" })]) {
      const session = storage();
      session.setItem(DISCORD_SESSION_KEY, content);
      expect(readDiscordAccessToken(session, "user")).toBeNull();
      expect(session.getItem(DISCORD_SESSION_KEY)).toBeNull();
    }
  });

  it("rejects malformed OAuth expiration and empty credentials", () => {
    const session = storage();
    for (const expiry of [0, -1, NaN, Infinity]) {
      expect(() => storeDiscordSession(session, "user", "token", expiry)).toThrow();
    }
    expect(() => storeDiscordSession(session, "user", "", 60)).toThrow();
    expect(readDiscordAccessToken(session, "user")).toBeNull();
  });
});

describe("persistent StewardSync credentials", () => {
  it("only persists session fields and never accepts a Discord or test bearer", () => {
    const local = storage();
    const key = getDiscordSessionKey("https://example.test/");
    const session = { userId: "staff", expiresAt: Date.now() + 60000, sessionToken: "ss_sess_verified", accessToken: "raw" };
    storeUserSession(local, key, session);
    const raw = local.getItem(getDiscordSessionKey("https://example.test"));
    expect(raw).not.toContain("raw");
    expect(readUserSession(raw, "staff")).toBe(session.sessionToken);
    expect(readUserSession(raw, "driver")).toBeNull();
    expect(local.getItem(getDiscordSessionKey("https://another.test"))).toBeNull();
    for (const sessionToken of ["discord", "test-mode-session:fixture", ""]) {
      expect(() => storeUserSession(local, key, { ...session, sessionToken })).toThrow();
      expect(readUserSession(JSON.stringify({ ...session, sessionToken }), "staff")).toBeNull();
    }
    expect(local.getItem(key)).toBe(raw);
  });

  it("treats malformed and expired entries as unauthenticated", () => {
    for (const raw of [null, "bad-json", "null", "{}", JSON.stringify({
      userId: "staff", sessionToken: "ss_sess_expired", expiresAt: Date.now(),
    })]) expect(readUserSession(raw, "staff")).toBeNull();
  });
});

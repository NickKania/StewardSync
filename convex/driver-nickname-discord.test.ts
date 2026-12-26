import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getFunctionName } from "convex/server";
import { syncForSeries } from "./driverNicknameDiscord";

const originalFetch = globalThis.fetch;
const env = ["DISCORD_GUILD_ID", "DISCORD_RACE_REVIEW_CHANNEL_ID", "DISCORD_BOT_TOKEN", "STEWARDSYNC_TEST_MODE"];
const original = new Map(env.map(key => [key, process.env[key]]));
beforeEach(() => {
  process.env.DISCORD_BOT_TOKEN = "fixture";
  process.env.DISCORD_GUILD_ID = "100";
  process.env.DISCORD_RACE_REVIEW_CHANNEL_ID = "200";
  delete process.env.STEWARDSYNC_TEST_MODE;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of original) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function fixture(ids: string[], channel: unknown = { guild_id: "100" }) {
  const requests: string[] = [];
  const updates: unknown[] = [];
  const audits: unknown[] = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input).replace("https://discord.com/api/v10", "");
    requests.push(`${init?.method} ${path}`);
    if (path === "/channels/200") return Response.json(channel);
    if (path === "/users/@me") return Response.json({ id: "bot" });
    if (path === "/guilds/100") return Response.json({
      owner_id: "owner",
      roles: [{ id: "100", position: 0 }, { id: "101", position: 2 }, { id: "102", position: 1 }],
    });
    const id = path.split("/").at(-1);
    if (init?.method === "PATCH") {
      if (id === "denied") return new Response("Missing Permissions", { status: 403 });
      updates.push([path, JSON.parse(String(init.body)), new Headers(init.headers).get("X-Audit-Log-Reason")]);
      return Response.json({});
    }
    if (id === "missing") return new Response(null, { status: 404 });
    if (id === "bot") return Response.json({ roles: ["102"] });
    if (id === "higher") return Response.json({ roles: ["101"] });
    return Response.json({ nick: id === "correct" ? "Jane Smith #12" : "Old Nick", roles: [] });
  }) as typeof fetch;
  const ctx = {
    runQuery: async () => ({
      targets: ids.map(discordId => ({
        discordId, userId: `user-${discordId}`, officialName: "Jane Smith", driverNumbers: [12],
      })),
      skipped: 1,
    }),
    runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      audits.push([getFunctionName(ref), args]);
    },
  };
  return {
    requests, updates, audits,
    run: () => syncForSeries._handler(ctx as never, { championshipId: "series", changedByUserId: "manager" } as never),
  };
}

describe("Discord nickname REST sync", () => {
  it("uses the configured guild and audits only successful renames", async () => {
    const test = fixture(["owner", "higher", "missing", "correct", "denied", "driver"]);
    const result = await test.run();
    expect(result).toMatchObject({ updated: 1, unchanged: 1, skipped: 4, failed: 1 });
    expect(result.errors[0]).toContain("Missing Permissions");
    expect(test.requests).not.toContain("GET /channels/200");
    expect(test.updates).toEqual([
      ["/guilds/100/members/driver", { nick: "Jane Smith #12" }, "StewardSync%20driver%20import"],
    ]);
    expect(test.audits).toEqual([["driverNicknames:recordNicknameChanges", {
      changedByUserId: "manager",
      changes: [{ userId: "user-driver", fromNickname: "Old Nick", toNickname: "Jane Smith #12" }],
    }]]);
  });

  it("falls back to the race review channel's guild", async () => {
    delete process.env.DISCORD_GUILD_ID;
    const test = fixture(["driver"]);
    expect((await test.run()).updated).toBe(1);
    expect(test.requests[0]).toBe("GET /channels/200");
  });

  for (const channel of [null, {}]) {
    it("reports a missing guild without attempting a rename", async () => {
      delete process.env.DISCORD_GUILD_ID;
      const test = fixture(["driver"], channel);
      expect((await test.run()).errors[0]).toContain("must belong to a server");
      expect(test.requests).toEqual(["GET /channels/200"]);
      expect(test.audits).toEqual([]);
    });
  }

  it("keeps fixture imports offline in test mode", async () => {
    process.env.STEWARDSYNC_TEST_MODE = "true";
    const test = fixture(["driver"]);
    expect((await test.run()).skipped).toBe(2);
    expect(test.requests).toEqual([]);
  });
});

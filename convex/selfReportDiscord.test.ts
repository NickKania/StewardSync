import { expect, it, spyOn } from "bun:test";
import type { ActionCtx } from "./_generated/server";
import { fetchMessagesInDateRange } from "./selfReportDiscord";

it("continues from the oldest snowflake, honors date boundaries and hydrates guild names", async () => {
  const startDate = Date.UTC(2026, 4, 9);
  const endDate = startDate + 3000;
  const env = {
    DISCORD_SELF_REPORT_CHANNEL_ID: "42",
    DISCORD_BOT_TOKEN: "fixture-token",
    STEWARDSYNC_TEST_MODE: "false",
  };
  const previous = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  const content = [
    "Your Name & Car Number: <@700007>",
    "Name & Car Number of Other Driver: <@800008>",
    "Race and Race Number: Brands Hatch R2",
    "Lap Number and Location: Lap 3 Turn 4",
    "Description of Incident: I misjudged the corner.",
  ].join("\n");
  const beforeCursors: string[] = [];
  const message = (id: string, timestamp: number) => ({
    id, timestamp: new Date(timestamp).toISOString(), content,
    author: { id: "700007", username: "author" }, member: { nick: "Guild Author" },
    mentions: [{ id: "800008", username: "other_driver" }],
  });
  const discord = spyOn(globalThis, "fetch").mockImplementation(async (request) => {
    const url = new URL(String(request));
    if (url.pathname.endsWith("/channels/42")) return Response.json({ guild_id: "43" });
    if (url.pathname.endsWith("/guilds/43/members/800008")) return Response.json({ nick: "Guild Other Driver" });
    if (!url.pathname.endsWith("/channels/42/messages")) throw new Error(`Unexpected Discord request: ${url.pathname}`);
    const before = url.searchParams.get("before")!;
    beforeCursors.push(before);
    if (before === "102") {
      expect(url.searchParams.get("limit")).toBe("1");
      return Response.json([message("101", startDate - 1)]);
    }
    expect(url.searchParams.get("limit")).toBe("3");
    return Response.json([
      message("104", endDate),
      message("103", endDate - 1),
      message("102", startDate),
    ]);
  });
  try {
    const result = await fetchMessagesInDateRange._handler({} as ActionCtx, { startDate, endDate, limit: 2 });
    expect(beforeCursors).toEqual([String((BigInt(endDate + 1) - 1420070400000n) << 22n), "102"]);
    expect(result.truncated).toBe(false);
    expect(result.messages).toMatchObject([
      {
        id: "102", timestamp: startDate, url: "https://discord.com/channels/43/42/102",
        authorDisplayName: "Guild Author", mentions: [{ id: "800008", displayName: "Guild Other Driver" }],
      },
      { id: "103", timestamp: endDate - 1 },
    ]);
    expect(discord.mock.calls.filter(([request]) => String(request).endsWith("/members/800008"))).toHaveLength(1);
  } finally {
    discord.mockRestore();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

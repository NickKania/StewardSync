import { internalAction } from "./_generated/server";
import { v } from "convex/values";
import { discordRequest, getEnvOrThrow } from "./discord";
import { getDiscordSnowflakeAfter } from "./lib/discordMessage";
import { isSelfReportFormat } from "./lib/selfReportParser";
import { isTestModeEnabled } from "./lib/testMode";
import { UserFacingError } from "./lib/errors";

export const discordMessageValidator = v.object({
  id: v.string(),
  content: v.string(),
  authorId: v.string(),
  authorUsername: v.string(),
  authorDisplayName: v.optional(v.string()),
  timestamp: v.optional(v.number()),
  url: v.string(),
  mentions: v.optional(v.array(v.object({
    id: v.string(),
    username: v.string(),
    globalName: v.optional(v.string()),
    displayName: v.optional(v.string()),
  }))),
});

export type DiscordMessage = typeof discordMessageValidator.type;

interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  member?: { nick?: string | null };
}

interface ChannelMessage {
  id: string;
  content: string;
  timestamp: string;
  author: DiscordUser;
  member?: { nick?: string | null };
  mentions: DiscordUser[];
}

const MAX_SCAN_MESSAGES = 500;

export const fetchMessagesInDateRange = internalAction({
  args: {
    startDate: v.number(),
    endDate: v.number(),
    limit: v.optional(v.number()),
  },
  handler: async (_ctx, args): Promise<{ messages: DiscordMessage[]; truncated: boolean }> => {
    if (isTestModeEnabled()) {
      throw new UserFacingError("Use Paste / Test Messages in Local Test Mode");
    }
    const channelId = getEnvOrThrow("DISCORD_SELF_REPORT_CHANNEL_ID");
    if (!/^\d+$/.test(channelId)) throw new Error("Invalid Discord self-report channel ID");
    const channel = await discordRequest<{ guild_id?: string }>("GET", `/channels/${channelId}`);
    const guildId = channel.guild_id;
    const memberNames = new Map<string, Promise<string | null>>();

    async function getDisplayName(user: DiscordUser, member = user.member): Promise<string> {
      if (member) return member.nick ?? user.global_name ?? user.username;
      if (!guildId) return user.global_name ?? user.username;
      let nickname = memberNames.get(user.id);
      if (!nickname) {
        nickname = discordRequest<{ nick?: string | null }>("GET", `/guilds/${guildId}/members/${user.id}`)
          .then((entry) => entry.nick ?? null)
          .catch((error: unknown) => {
            console.warn("[SelfReportDiscord] Guild nickname lookup failed.", {
              userId: user.id,
              error: error instanceof Error ? error.message : "Unknown error",
            });
            return null;
          });
        memberNames.set(user.id, nickname);
      }
      return (await nickname) ?? user.global_name ?? user.username;
    }

    const collected: ChannelMessage[] = [];
    const limit = Math.min(args.limit ?? MAX_SCAN_MESSAGES, MAX_SCAN_MESSAGES);
    const endSnowflake = getDiscordSnowflakeAfter(args.endDate);
    if (endSnowflake <= 0n || limit < 1) return { messages: [], truncated: false };

    let before = endSnowflake.toString();
    let scanned = 0;
    let truncated = false;
    while (!truncated) {
      // Read one extra message to distinguish a capped scan from a full range.
      const pageSize = Math.min(100, limit - scanned + 1);
      const page = await discordRequest<ChannelMessage[]>(
        "GET", `/channels/${channelId}/messages?limit=${pageSize}&before=${before}`,
      );
      const last = page.at(-1);
      if (!last) break;
      for (const message of page) {
        const timestamp = Date.parse(message.timestamp);
        if (timestamp < args.startDate || timestamp >= args.endDate) continue;
        if (++scanned > limit) {
          truncated = true;
          break;
        }
        if (message.content.trim()) collected.push(message);
      }
      if (page.length < pageSize || Date.parse(last.timestamp) < args.startDate) break;
      before = last.id;
    }

    const results: Array<DiscordMessage & { timestamp: number }> = [];
    for (let index = 0; index < collected.length; index += 5) {
      results.push(...await Promise.all(collected.slice(index, index + 5).map(async (message) => {
        const base = {
          id: message.id,
          content: message.content,
          authorId: message.author.id,
          authorUsername: message.author.username,
          timestamp: Date.parse(message.timestamp),
          url: `https://discord.com/channels/${guildId ?? "@me"}/${channelId}/${message.id}`,
        };
        if (!isSelfReportFormat(message.content)) {
          return {
            ...base,
            ...(message.mentions.length ? {
              mentions: message.mentions.map((user) => ({
                id: user.id,
                username: user.username,
                ...(user.global_name ? { globalName: user.global_name } : {}),
              })),
            } : {}),
          };
        }
        return {
          ...base,
          authorDisplayName: await getDisplayName(message.author, message.member),
          mentions: await Promise.all(message.mentions.map(async (user) => ({
            id: user.id,
            username: user.username,
            ...(user.global_name ? { globalName: user.global_name } : {}),
            displayName: await getDisplayName(user),
          }))),
        };
      })));
    }
    return { messages: results.sort((a, b) => a.timestamp - b.timestamp), truncated };
  },
});

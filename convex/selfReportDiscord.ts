"use node";

import { action } from "./_generated/server";
import { v } from "convex/values";
import { Client, GatewayIntentBits, TextChannel } from "discord.js";

export interface DiscordMessage {
  id: string;
  content: string;
  authorId: string;
  authorUsername: string;
  timestamp: number;
  url: string;
}

const getEnvOrThrow = (key: string): string => {
  const value = process.env[key];
  if (!value) {
    throw new Error(`${key} is not configured.`);
  }
  return value;
};

const toErrorMessage = (error: unknown, fallback: string): string => {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
};

const withDiscordClient = async <T>(
  callback: (client: Client) => Promise<T>
): Promise<T> => {
  const token = getEnvOrThrow("DISCORD_BOT_TOKEN");
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
  });

  console.info("[SelfReportDiscord] Logging in Discord bot client.");
  await client.login(token);
  console.info("[SelfReportDiscord] Discord bot login succeeded.", {
    botUserId: client.user?.id ?? null,
  });

  try {
    return await callback(client);
  } finally {
    client.destroy();
  }
};

export const fetchMessagesInDateRange = action({
  args: {
    startDate: v.number(),
    endDate: v.number(),
    limit: v.optional(v.number()),
  },
  handler: async (_ctx, args): Promise<DiscordMessage[]> => {
    const channelId = getEnvOrThrow("DISCORD_SELF_REPORT_CHANNEL_ID");
    const limit = args.limit ?? 500;

    console.info("[SelfReportDiscord] fetchMessagesInDateRange started.", {
      channelId,
      startDate: new Date(args.startDate).toISOString(),
      endDate: new Date(args.endDate).toISOString(),
      limit,
    });

    try {
      const messages = await withDiscordClient(async (client) => {
        const channel = await client.channels.fetch(channelId);
        if (!channel || !channel.isTextBased()) {
          throw new Error(
            `Channel ${channelId} not found or is not a text channel`
          );
        }

        const textChannel = channel as TextChannel;
        const collectedMessages: DiscordMessage[] = [];
        let lastId: string | undefined;

        while (collectedMessages.length < limit) {
          const fetchOptions: { limit: number; before?: string } = {
            limit: Math.min(100, limit - collectedMessages.length),
          };
          if (lastId) {
            fetchOptions.before = lastId;
          }

          const batch = await textChannel.messages.fetch(fetchOptions);
          if (batch.size === 0) break;

          for (const [, msg] of batch) {
            const msgTimestamp = msg.createdTimestamp;

            if (msgTimestamp < args.startDate) {
              return collectedMessages;
            }

            if (msgTimestamp >= args.startDate && msgTimestamp <= args.endDate) {
              if (msg.content && msg.content.trim().length > 0) {
                collectedMessages.push({
                  id: msg.id,
                  content: msg.content,
                  authorId: msg.author.id,
                  authorUsername: msg.author.username,
                  timestamp: msgTimestamp,
                  url: msg.url,
                });
              }
            }
          }

          lastId = batch.last()?.id;
        }

        return collectedMessages;
      });

      console.info("[SelfReportDiscord] fetchMessagesInDateRange completed.", {
        messageCount: messages.length,
      });

      return messages.sort((a, b) => a.timestamp - b.timestamp);
    } catch (error: unknown) {
      const message = toErrorMessage(
        error,
        "Failed to fetch Discord messages."
      );
      console.error("[SelfReportDiscord] fetchMessagesInDateRange failed.", {
        error: message,
      });
      throw new Error(message);
    }
  },
});

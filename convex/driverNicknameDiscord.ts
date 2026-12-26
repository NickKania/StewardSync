import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction } from "./_generated/server";
import { discordRequest, DiscordRestError, getEnvOrThrow } from "./discord";
import {
  syncDriverNicknames,
  type DriverNicknameTargets,
  type NicknameGuild,
  type NicknameSyncResult,
} from "./lib/discordNicknames";
import { isTestModeEnabled } from "./lib/testMode";

interface GuildMember {
  nick?: string | null;
  roles: string[];
}

async function resolveGuildId(): Promise<string> {
  const guildId = process.env["DISCORD_GUILD_ID"];
  if (guildId) return guildId;
  const channelId = getEnvOrThrow("DISCORD_RACE_REVIEW_CHANNEL_ID");
  const channel = await discordRequest<{ guild_id?: string }>("GET", `/channels/${channelId}`);
  if (!channel?.guild_id) throw new Error("Discord race review channel must belong to a server");
  return channel.guild_id;
}

/** Resolve the bot's role once per import so higher-ranked members are skipped. */
async function resolveNicknameGuild(): Promise<NicknameGuild> {
  const guildId = await resolveGuildId();
  const path = `/guilds/${guildId}`;
  const guild = await discordRequest<{
    owner_id: string;
    roles: Array<{ id: string; position: number }>;
  }>("GET", path);
  const bot = await discordRequest<{ id: string }>("GET", "/users/@me");
  const botMember = await discordRequest<GuildMember>("GET", `${path}/members/${bot.id}`);
  // Discord orders roles at the same position by snowflake, oldest first.
  const roles = guild.roles.sort((a, b) =>
    b.position - a.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1),
  );
  const rank = (member: GuildMember) =>
    roles.findIndex(role => role.id === guildId || member.roles.includes(role.id));
  const botRank = rank(botMember);
  return {
    members: {
      async fetch(discordId) {
        const memberPath = `${path}/members/${discordId}`;
        let member: GuildMember;
        try {
          member = await discordRequest<GuildMember>("GET", memberPath);
        } catch (error) {
          if (error instanceof DiscordRestError && error.status === 404) return null;
          throw error;
        }
        return {
          nickname: member.nick ?? null,
          manageable: discordId !== guild.owner_id && botRank >= 0 && botRank < rank(member),
          setNickname: (nick, reason) => discordRequest("PATCH", memberPath, { nick }, reason),
        };
      },
    },
  };
}

export const syncForSeries = internalAction({
  args: {
    championshipId: v.id("series"),
    changedByUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args): Promise<NicknameSyncResult> => {
    const targets: DriverNicknameTargets = await ctx.runQuery(
      internal.driverNicknames.getForSeries, { championshipId: args.championshipId },
    );
    if (targets.targets.length === 0 || isTestModeEnabled()) {
      return { updated: 0, unchanged: 0, skipped: targets.skipped + targets.targets.length, failed: 0, errors: [] };
    }

    try {
      const guild = await resolveNicknameGuild();
      const result = await syncDriverNicknames(guild, targets);
      if (result.failed > 0) console.error("Discord nickname sync failures:", result.errors);
      if (result.changes.length > 0) {
        // Renames already happened on Discord; an audit-write failure must
        // not misreport the sync itself, so log it and keep the counts.
        try {
          await ctx.runMutation(internal.driverNicknames.recordNicknameChanges, {
            ...(args.changedByUserId ? { changedByUserId: args.changedByUserId } : {}),
            changes: result.changes.map((change) => ({
              userId: change.userId as Id<"users">,
              ...(change.fromNickname !== null ? { fromNickname: change.fromNickname } : {}),
              toNickname: change.toNickname,
            })),
          });
        } catch (auditError) {
          console.error("Failed to audit Discord nickname changes:", auditError);
        }
      }
      const { changes: _changes, ...summary } = result;
      return summary;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Discord nickname sync failed:", message);
      return {
        updated: 0, unchanged: 0, skipped: targets.skipped,
        failed: targets.targets.length, errors: [message],
      };
    }
  },
});

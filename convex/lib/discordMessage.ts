const DISCORD_MESSAGE_URL = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d+|@me)\/\d+\/(\d+)(?:[/?#].*)?$/;
const DISCORD_EPOCH = 1420070400000n;
const TEST_MODE_DISCORD_ID = /^test-mode-[\w-]+$/;

export function getDiscordMessageId(url: string): string | undefined {
  const match = url.match(DISCORD_MESSAGE_URL);
  return match?.[0] === url ? match[2] : undefined;
}

export function isDiscordAuthorId(id: string, allowTestMode: boolean): boolean {
  return /^\d+$/.test(id) || (allowTestMode && TEST_MODE_DISCORD_ID.test(id));
}

export function getDiscordMessageTimestamp(id: string): number {
  return Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
}

export function getDiscordSnowflakeAfter(timestamp: number): bigint {
  return (BigInt(Math.floor(timestamp) + 1) - DISCORD_EPOCH) << 22n;
}

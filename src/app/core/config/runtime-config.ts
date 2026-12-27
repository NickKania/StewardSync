import { environment } from '../../../environments/environment';

const runtimeConfig = (
  globalThis as typeof globalThis & {
    __STEWARDSYNC_CONFIG__?: {
      convexUrl?: string;
      discordClientId?: string;
    };
  }
).__STEWARDSYNC_CONFIG__;

export const appRuntimeConfig = {
  convexUrl: runtimeConfig?.convexUrl || environment.convexUrl,
  discordClientId: runtimeConfig?.discordClientId || environment.discordClientId,
} as const;

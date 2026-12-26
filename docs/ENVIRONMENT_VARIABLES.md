# Environment Variables

The StewardSync application now reads environment variables directly from the system instead of using hardcoded configuration files.

## How It Works

1. **Development Build (`build:local`)**: Reads from `.env` file in the project root
2. **Production Build (`build`)**: Reads from build-time environment variables
3. **Runtime**: Fallback to default values if server endpoint fails

## Environment Variables

### Required

- `PUBLIC_CONVEX_URL`: The URL of your Convex backend (e.g., `http://127.0.0.1:3210` or `https://your-project.convex.cloud`)

- `DISCORD_CLIENT_ID` — Required for Discord login. Set the same numeric client ID on the frontend and in that deployment’s Convex environment. Missing or mismatched configuration prevents sign-in. Configure the exact callback URL ending in `/auth/callback` and request only `identify`. No client secret belongs in the browser.

## Browser sessions

- Set `SESSION_SIGNING_KEY` **only in the Convex deployment environment**. Generate a separate random value per deployment, for example with `openssl rand -hex 32`, and store it using the dashboard. Keep it out of browser configuration, version control and logs. Rotating the key invalidates current access tokens. Revoke the associated database sessions to invalidate device cookies too.
- On Vercel, set `PUBLIC_CONVEX_URL` at runtime. The session function maps a Convex Cloud URL to its corresponding HTTP actions site. For a custom deployment, set `CONVEX_SITE_URL` on Vercel to its HTTPS actions origin.
- Other hosting must proxy `POST /api/session` on the application origin to the matching Convex HTTP action. Preserve the session cookie, `Set-Cookie`, content type and `X-StewardSync` header. Disable caching and cross-origin access. Use HTTPS. Angular development uses a local proxy and defaults to the next port for a loopback backend. Set `CONVEX_SITE_URL` for a different actions port.
- Each browser shares a host-only HttpOnly cookie across tabs. Access tokens last up to 15 minutes, renew during use and are checked against the session row on every protected operation. A session expires after 30 days or seven days of inactivity. Background renewals from idle tabs leave the inactivity deadline unchanged. Never copy session rows or signing keys between environments.

### Optional backend settings

- `DISCORD_BOT_TOKEN`: Discord bot token used for race ban review meeting notifications and self-report message fetching
- `DISCORD_RACE_REVIEW_CHANNEL_ID`: Parent Discord **text channel** ID used to create private meeting threads
- `DISCORD_SELF_REPORT_CHANNEL_ID`: Discord **text channel** ID where drivers submit self-reports for incident linking
- `JEV_API_KEY` (or `TYPESAFE_API_KEY`): TypeSafe AI Jev System One API key for AI-powered self-report matching
- `STEWARDSYNC_TEST_MODE` enables anonymous test fixture and identity operations when set to `true` on the local Convex deployment. The local startup scripts set it after verifying the deployment and checking for Discord notification credentials. Never enable it on staging or production. [Local Test Mode guide](LOCAL_TEST_MODE.md)

## Using with Docker

The application automatically injects environment variables when running in Docker containers:

```bash
# Copy the docker example file
cp .env.docker.example .env.docker

# Set your variables
export CONVEX_INSTANCE_SECRET=$(openssl rand -hex 32)
export PUBLIC_CONVEX_URL=http://localhost:3210
```

## Local Development

Create a `.env` file in the project root:

```bash
PUBLIC_CONVEX_URL=http://127.0.0.1:3210
DISCORD_CLIENT_ID=your-discord-client-id
```

Set `DISCORD_CLIENT_ID` separately in the Convex deployment environment. Keep the following optional secrets and channel settings on the backend.

```bash
DISCORD_BOT_TOKEN=your-discord-bot-token
DISCORD_RACE_REVIEW_CHANNEL_ID=your-discord-text-channel-id
DISCORD_SELF_REPORT_CHANNEL_ID=your-self-report-channel-id
JEV_API_KEY=your-jev-api-key
```

`DISCORD_RACE_REVIEW_CHANNEL_ID` must point to a guild text channel that allows private thread creation. Forum channels are not supported for race ban review notifications.

`DISCORD_SELF_REPORT_CHANNEL_ID` must point to a text channel where drivers submit self-reports in the standard format. The bot requires "Read Message History" permission in this channel.

`JEV_API_KEY` (or `TYPESAFE_API_KEY`) is required for AI-powered self-report matching. Get your API key from [TypeSafe AI](https://console.typesafe.ai). The `jev-latest` System One decision model (`https://api.typesafe.ai/v1/systemone`) is used to rank ambiguous self-report matches against candidate incident tickets.

## Angular Build Configurations

The application supports three build configurations:

### Development (default)
- Uses `environment.ts` with development defaults
- Use Local Test Mode for fixture identities
- Local Convex URL

### Production
- Uses `environment.prod.ts`
- Requires verified Discord sign-in
- Production Convex URL

### Local
- Uses `environment.local.ts`
- Local Convex URL
- Discord application client ID

Copy `src/environments/environment.local.example.ts` to
`src/environments/environment.local.ts` and fill in your local values before
running `bun run start` or `bun run start:local`.

## Runtime Configuration

The browser reads public settings from the generated `runtime-config.js` file.
Angular environment files supply fallback values.

## Troubleshooting

### Build errors related to environment variables

1. Ensure all required variables are set in your `.env` file
2. Check that the file is in the project root (not in src/)
3. Verify the variable names match exactly (case-sensitive)

### Runtime configuration not loading

1. Check browser console for errors
2. Verify the browser loads `runtime-config.js`
3. Check that environment variables are set correctly in your environment

## Security Notes

- Never commit `.env` files to version control
- Use `.env.example` or `.env.docker.example` as templates
- Keep `DISCORD_BOT_TOKEN` secure
- Rotate secrets regularly

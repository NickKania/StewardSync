# StewardSync

A unified application for reviewing and reporting sim-racing incidents. Drivers file incident reports, stewards review them, and head stewards/event managers finalize rulings.

## Tech Stack

- **Frontend:** Angular 17+ (standalone components, signals)
- **Backend:** Convex (self-hosted or cloud)
- **Authentication:** Discord OAuth 2.0 (PKCE flow)
- **Styling:** Tailwind CSS 3.x
- **Package Manager:** bun

## Prerequisites

- [bun](https://bun.sh)
- Node.js 20 (via `nvm` or similar)

## Getting Started

### 1. Install dependencies

```bash
nvm use 20
bun install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env` and set:
- `PUBLIC_CONVEX_URL` — Your Convex deployment URL (cloud or self-hosted)
- `DISCORD_CLIENT_ID` — Set the same Discord application ID in the frontend configuration and the Convex deployment environment. Use a separate Discord application for each environment.

Manual driver/event imports and schedule management require an event manager or
league manager with a valid StewardSync session. StewardSync verifies the
Discord identity at sign-in, then checks the session, account and current role
for each request. If an import fails because the session expired, use
**Reconnect Discord** on the Series Management page to sign in again.
Scheduled imports run internally without an interactive login.

Driver imports also check linked users' Discord server nicknames after updating
the roster. Nicknames use the StewardSync official name and unique car numbers
from active registrations in active series (for example, `Jane Smith #12/34`).
Existing nicknames are preserved when they contain every complete name part and
car number (so `Joanne` does not match `Ann`, and `GT3` does not satisfy car
number 3), ignoring case, accents, hyphen/space differences, and leading zeros
in car numbers, and allowing extra nickname text. Users without a linked
Discord account, users not in the Discord server, and members the bot cannot
rename (such as the server owner) are skipped; drivers without a car number
use their name. Every successful rename is recorded in the change history
against the user (field `discordNickname`), attributed to the manager who ran
a manual import.

Set `DISCORD_BOT_TOKEN` on the Convex backend and optionally `DISCORD_GUILD_ID`.
When no guild ID is set, the server containing `DISCORD_RACE_REVIEW_CHANNEL_ID`
is used. The bot needs **Manage Nicknames** and a role above the drivers it
renames. Nickname failures are reported separately from successful roster imports.
Names exceeding Discord's 32-character limit are reported rather than truncated.

### 3. Set up Convex

**Option A: Convex Cloud (recommended for getting started)**

```bash
bun x convex dev
```

This will prompt you to create or link a Convex project.

**Option B: Self-hosted Convex**

Follow the [Convex self-hosting guide](https://docs.convex.dev/self-hosted) to set up your own backend.

### 4. Start development

```bash
bun run dev
```

This starts both the Convex dev server and Angular dev server concurrently.

- App: `http://localhost:4200`
- Convex Dashboard: Available via `bun x convex dashboard`

## Local Test Mode

On Linux, macOS, or WSL, run `bun run test-mode:local` to start a local Convex backend and Angular. Open the loopback URL printed by the launcher to switch test identities and stage racing scenarios. Use `bun run test-mode:backend` for CLI automation. [Local Test Mode guide](docs/LOCAL_TEST_MODE.md)

## Useful Commands

```bash
bun run dev              # Start Convex + Angular dev servers
bun run start            # Start Angular only
bun run start:local      # Start Angular with local Convex config
bun run build:prod       # Production build (generates runtime-config.js)
bun run test             # Run unit tests
bun run convex:deploy    # Deploy Convex functions
```

## Role-Based Access

| Role | Capabilities |
|------|-------------|
| **Driver** | Submit incident reports, view own reports |
| **Steward** | View all reports, submit reviews, edit incident descriptions |
| **Head Steward** | All steward actions + finalize reports |
| **Event Manager** | All head steward actions + manage series/events |
| **League Manager** | Full administrative access + user/role management |

### Authentication and rollout

Discord login uses PKCE with the `identify` scope. Convex verifies the issuing application,
scope, expiry and Discord user before issuing a StewardSync session. Every protected
request checks the session. Role changes revoke all browser sessions for the affected user.
A manager must verify and link new driver accounts explicitly.

Deploy the frontend and Convex changes together after configuring `DISCORD_CLIENT_ID`
on both sides. Older clients and previously issued 30-day credentials stop working.
Set a separate random `SESSION_SIGNING_KEY` in each Convex deployment and configure the
[same-origin session endpoint](docs/ENVIRONMENT_VARIABLES.md#browser-sessions).
A Secure, HttpOnly cookie keeps users signed in across reloads and tabs for up to
30 days, with a seven-day inactivity limit and at most five browser sessions per account.
The app renews short-lived access tokens in memory. Sign out on shared devices.

The account menu supports individual and all-session sign-out. League managers can
use **User Management → Edit User → Sign out all devices** to revoke another user's
StewardSync sessions. The audit history records the manager, target user and time.
This permits a fresh Discord login and leaves existing Discord grants and agent tokens
unchanged. [Agent credentials](docs/MCP_SERVER.md)
have separate expiration and revocation controls.

For a development copy, follow [safe data sync](docs/SAFE_DATA_SYNC.md). Review
and securely remove old unsanitized copies separately. Existing archives, historical
logs, and previously issued Discord grants are unaffected by this code update.

## Project Structure

```
StewardSync/
├── convex/              # Convex backend
│   ├── schema.ts        # Database schema
│   ├── lib/             # Shared utilities (auth, audit, errors)
│   ├── reports.ts       # Report CRUD + finalization
│   ├── reviews.ts       # Review CRUD
│   └── ...              # Other domain modules
├── src/
│   └── app/
│       ├── core/        # Services, guards, models
│       ├── shared/      # Reusable UI components, directives, pipes
│       ├── features/    # Feature modules (auth, reports, reviews, etc.)
│       └── layout/      # Header, sidebar
├── scripts/             # Build and deployment scripts
└── docs/                # Documentation
```

## Deployment

### Vercel (Frontend)

See [docs/vercel-deployment.md](docs/vercel-deployment.md) for deploying the Angular frontend to Vercel.

### Convex (Backend)

Deploy to Convex Cloud:

```bash
bun run convex:deploy
```

Or self-host using the [Convex self-hosting documentation](https://docs.convex.dev/self-hosted).

## Contributing

Contributions are welcome! Please ensure you:

1. Follow the existing code patterns and conventions
2. Test your changes thoroughly
3. Keep files under 300 lines when possible

## License

[MIT](LICENSE)

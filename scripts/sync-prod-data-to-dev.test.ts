import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "bun:test";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

it("uses a ZIP export, imports only the sanitized ZIP, and cleans the workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "stewardsync-sync-test-"));
  temporaryDirectories.push(root);
  const fixtureDir = join(root, "fixture");
  const exportDir = join(root, "exports");
  const fakeBin = join(root, "bin");
  await mkdir(join(fixtureDir, "users"), { recursive: true });
  await mkdir(join(fixtureDir, "userSessions"), { recursive: true });
  await mkdir(join(fixtureDir, "_tables"), { recursive: true });
  await mkdir(fakeBin, { recursive: true });
  await writeFile(join(fixtureDir, "README.md"), "production metadata\n");
  await writeFile(join(fixtureDir, "users", "documents.jsonl"), `${JSON.stringify({
    _id: "users:1", _creationTime: 1, name: "Production Person", discordId: "123456789012345678",
    discordUsername: "production-user", roleId: "roles:driver", createdAt: 1,
  })}\n`);
  await writeFile(join(fixtureDir, "users", "generated_schema.jsonl"), '"uniform"\n');
  await writeFile(join(fixtureDir, "userSessions", "documents.jsonl"), `${JSON.stringify({
    _id: "userSessions:1", _creationTime: 1, token: "raw-session-token",
  })}\n`);
  await writeFile(join(fixtureDir, "_tables", "documents.jsonl"), `${JSON.stringify({
    name: "users", id: 1,
  })}\n`);
  const fixtureZip = join(root, "fixture.zip");
  const zipResult = Bun.spawnSync(["bsdtar", "-a", "-cf", fixtureZip, "."], { cwd: fixtureDir });
  expect(zipResult.exitCode).toBe(0);

  const importList = join(root, "import-list.txt");
  const importedUsers = join(root, "imported-users.jsonl");
  // Keep the fixture independent of the host's NVM and installed Node versions.
  const fakeNvm = join(fakeBin, "nvm");
  await writeFile(fakeNvm, '#!/usr/bin/env bash\n[[ "$*" == "use 20" ]]\n', { mode: 0o755 });
  const fakeBun = join(fakeBin, "bun");
  await writeFile(fakeBun, `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "x" ] && [ "\${2:-}" = "convex" ] && [ "\${3:-}" = "export" ]; then
  path=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--path" ]; then path="$2"; shift 2; continue; fi
    shift
  done
  cp "$FIXTURE_ZIP" "$path"
  exit 0
fi
if [ "\${1:-}" = "-e" ] || [ "\${1:-}" = "scripts/sanitize-convex-export.ts" ]; then
  exec "$REAL_BUN" "$@"
fi
if [ "\${1:-}" = "x" ] && [ "\${2:-}" = "convex" ] && [ "\${3:-}" = "import" ]; then
  archive="\${@: -1}"
  unzip -l "$archive" > "$IMPORT_LIST"
  unzip -p "$archive" '*users/documents.jsonl' > "$IMPORTED_USERS"
  exit 0
fi
echo "unexpected fake bun invocation" >&2
exit 1
`);
  await chmod(fakeBun, 0o755);
  const prodEnv = join(root, "production.env");
  const devEnv = join(root, "development.env");
  await writeFile(prodEnv, "CONVEX_DEPLOY_KEY=prod:one|secret\nCONVEX_URL=https://one.convex.cloud\nPUBLIC_CONVEX_URL='https://prod.example.org/#one'\n");
  await writeFile(devEnv, "NOTES=\"first\nCONVEX_DEPLOY_KEY=prod:ignored|secret\nlast\"\nCONVEX_DEPLOYMENT_TOKEN=dev:two|secret\nPUBLIC_CONVEX_URL='https://dev.example.org/#two'\n");

  const result = Bun.spawnSync(["bash", "scripts/sync-prod-data-to-dev.sh", "--yes"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env["PATH"]}`,
      FIXTURE_ZIP: fixtureZip,
      IMPORT_LIST: importList,
      IMPORTED_USERS: importedUsers,
      REAL_BUN: process.execPath,
      PROD_ENV_FILE: prodEnv,
      DEV_ENV_FILE: devEnv,
      EXPORT_DIR: exportDir,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
  const archiveListing = await readFile(importList, "utf8");
  expect(archiveListing).toContain("users/documents.jsonl");
  expect(archiveListing).toContain("users/generated_schema.jsonl");
  expect(archiveListing).toContain("_tables/documents.jsonl");
  expect(archiveListing).not.toContain("userSessions/documents.jsonl");
  const sanitizedUser = await readFile(importedUsers, "utf8");
  expect(sanitizedUser).toContain("[DEV USER 1]");
  expect(sanitizedUser).not.toContain("Production Person");
  expect(sanitizedUser).not.toContain("123456789012345678");
  expect(await readdir(exportDir)).toEqual([]);
});

it("refuses production and development env files that resolve to the same deployment", async () => {
  const root = await mkdtemp(join(tmpdir(), "stewardsync-sync-same-target-"));
  temporaryDirectories.push(root);
  const env = join(root, "same.env");
  await writeFile(env, "CONVEX_DEPLOYMENT=prod/same\n");
  const result = Bun.spawnSync(["bash", "scripts/sync-prod-data-to-dev.sh", "--yes"], {
    cwd: process.cwd(),
    env: { ...process.env, PROD_ENV_FILE: env, DEV_ENV_FILE: env, EXPORT_DIR: join(root, "exports") },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(1);
  expect(new TextDecoder().decode(result.stderr)).toContain("same env file");
});

it.each([
  ["production token with dev name", "CONVEX_DEPLOYMENT=prod:one",
    "CONVEX_DEPLOYMENT=dev:ok\nCONVEX_DEPLOYMENT_TOKEN=prod:sample|secret"],
  ["colon production token", "CONVEX_DEPLOYMENT=prod:one", "CONVEX_DEPLOYMENT_TOKEN: prod:sample|secret"],
  ["shadowed production token", "CONVEX_DEPLOYMENT=prod:one",
    "CONVEX_DEPLOYMENT_TOKEN=prod:sample|secret\nCONVEX_DEPLOYMENT_TOKEN: dev:ok|secret"],
  ["production token behind key", "CONVEX_DEPLOYMENT=prod:one",
    "CONVEX_DEPLOY_KEY=dev:ok|secret\nCONVEX_DEPLOYMENT_TOKEN=prod:sample|secret"],
  ["copied token", "CONVEX_DEPLOYMENT_TOKEN=dev:foo|secret", "CONVEX_DEPLOYMENT_TOKEN=dev:foo|secret"],
  ["key and rotated token", "CONVEX_DEPLOY_KEY=prod:foo|secret", "CONVEX_DEPLOYMENT_TOKEN=dev:foo|rotated"],
  ["token and URL", "CONVEX_DEPLOYMENT_TOKEN=prod:foo|secret", "CONVEX_URL=https://foo.convex.cloud"],
  ["token and name", "CONVEX_DEPLOYMENT_TOKEN=prod:foo|secret", "CONVEX_DEPLOYMENT=dev:foo"],
  ["opaque token", "CONVEX_DEPLOYMENT=prod:one", "CONVEX_DEPLOYMENT=dev:ok\nCONVEX_DEPLOYMENT_TOKEN=opaque-secret"],
  ["legacy token", "CONVEX_DEPLOYMENT=prod:one", "CONVEX_DEPLOYMENT_TOKEN=sample|secret"],
  ["project key", "CONVEX_DEPLOYMENT=prod:one", "CONVEX_DEPLOY_KEY=project:team:project|secret"],
  ["colon production key", "CONVEX_DEPLOYMENT=prod:one", "CONVEX_DEPLOY_KEY: prod:sample|example"],
  ["colon deployment", "CONVEX_URL=https://same.convex.cloud", "CONVEX_DEPLOYMENT: dev:same"],
  ["shadowed production key", "CONVEX_DEPLOYMENT=prod:one",
    "CONVEX_DEPLOY_KEY=prod:sample|secret\nCONVEX_DEPLOY_KEY: dev:two|secret"],
  ["effective production key", "CONVEX_DEPLOYMENT=prod:one",
    "CONVEX_DEPLOY_KEY=dev:two|secret\nCONVEX_DEPLOY_KEY: prod:sample|secret"],
  ["last source assignment", "CONVEX_DEPLOYMENT=prod:one\nCONVEX_DEPLOYMENT: prod:two", "CONVEX_DEPLOYMENT=dev:two"],
  ["multiline quoted key", 'CONVEX_DEPLOY_KEY="opaque#secret\nsecond"', 'export CONVEX_DEPLOY_KEY: "opaque#secret\nsecond" # key'],
  ["empty destination", "CONVEX_DEPLOYMENT=prod:one", ""],
  ["empty source", "", "CONVEX_DEPLOYMENT=dev:two"],
  ["unknown destination", "CONVEX_DEPLOYMENT=prod:one", "OTHER=secret\nCONVEX_URL="],
  ["admin key alone", "CONVEX_DEPLOYMENT=prod:one", "CONVEX_SELF_HOSTED_ADMIN_KEY: secret"],
  ["public URL alone", "PUBLIC_CONVEX_URL=https://one.convex.cloud", "CONVEX_DEPLOYMENT=dev:two"],
  ["copied production key", "CONVEX_DEPLOY_KEY=prod:foo|secret", "CONVEX_DEPLOY_KEY=prod:foo|secret"],
  ["copied opaque key", "CONVEX_DEPLOY_KEY=opaque-secret\nCONVEX_URL=https://one.convex.cloud",
    "CONVEX_DEPLOY_KEY=opaque-secret\nCONVEX_URL=https://two.convex.cloud"],
  ["quoted hash in key", 'export CONVEX_DEPLOY_KEY="opaque#secret" # source',
    "CONVEX_DEPLOY_KEY='opaque#secret'   "],
  ["inline team comment", "CONVEX_DEPLOYMENT=dev:foo # team: bar   ", "export CONVEX_DEPLOYMENT = dev:foo  "],
  ["key and URL", "CONVEX_DEPLOY_KEY=prod:foo|secret", "CONVEX_URL=https://foo.convex.cloud/"],
  ["key and name", "CONVEX_DEPLOY_KEY=prod:foo|secret", "CONVEX_DEPLOYMENT=dev:foo"],
  ["name and key", "CONVEX_DEPLOYMENT=foo", "CONVEX_DEPLOY_KEY=dev:foo|secret"],
  ["rotated keys", "CONVEX_DEPLOY_KEY=dev:foo|secret", "CONVEX_DEPLOY_KEY=dev:foo|rotated"],
  ["self-hosted and public URLs", "CONVEX_SELF_HOSTED_URL=https://example.org/",
    "CONVEX_DEPLOYMENT=dev:two\nPUBLIC_CONVEX_URL=https://example.org # local"],
  ["self-hosted default HTTPS port", "CONVEX_SELF_HOSTED_URL=https://racing.example.org",
    "CONVEX_SELF_HOSTED_URL=https://racing.example.org:443/"],
  ["self-hosted default HTTP port and hostname casing", "CONVEX_SELF_HOSTED_URL=http://Racing.Example.ORG:80/",
    "CONVEX_SELF_HOSTED_URL=HTTP://racing.example.org"],
  ["self-hosted URL differing only by fragment", "CONVEX_SELF_HOSTED_URL='https://racing.example.org/#prod'",
    "CONVEX_SELF_HOSTED_URL='https://racing.example.org/#dev'"],
  ["self-hosted URL differing only by path on same origin", "CONVEX_SELF_HOSTED_URL=https://racing.example.org",
    "CONVEX_SELF_HOSTED_URL=https://racing.example.org/dev"],
  ["cloud URL with default port, casing, and path", "CONVEX_DEPLOY_KEY=prod:foo|secret",
    "CONVEX_URL=HTTPS://FOO.CONVEX.CLOUD:443/dev"],
  ["unrelated production key", "CONVEX_DEPLOYMENT=prod:one", "export CONVEX_DEPLOY_KEY='prod:two|secret' # key"],
  ["unrelated production name", "CONVEX_DEPLOYMENT=prod:one", "CONVEX_DEPLOYMENT=prod:two"],
])("refuses %s before invoking Convex", async (_, production, development) => {
  const root = await mkdtemp(join(tmpdir(), "stewardsync-sync-guard-"));
  temporaryDirectories.push(root);
  const prodEnv = join(root, "prod.env");
  const devEnv = join(root, "dev.env");
  await writeFile(prodEnv, production);
  await writeFile(devEnv, development);
  await writeFile(join(root, "bun"), `#!/bin/sh
if [ "$1" = "-e" ]; then exec "$REAL_BUN" "$@"; fi
touch "$CALL_MARKER"
exit 99
`, { mode: 0o755 });
  const result = Bun.spawnSync(["bash", "scripts/sync-prod-data-to-dev.sh", "--yes"], {
    env: {
      ...process.env, PATH: `${root}:${process.env["PATH"]}`, CALL_MARKER: join(root, "called"),
      REAL_BUN: process.execPath,
      PROD_ENV_FILE: prodEnv, DEV_ENV_FILE: devEnv, EXPORT_DIR: join(root, "exports"),
    },
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("Refusing to sync");
  expect(result.stdout.toString() + result.stderr.toString()).not.toMatch(/secret|example\b/);
  expect(await readdir(root)).not.toContain("called");
});

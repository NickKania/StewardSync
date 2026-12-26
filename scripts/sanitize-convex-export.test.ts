import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "bun:test";
import { sanitizeConvexExport } from "./sanitize-convex-export";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

async function fixture(): Promise<{ source: string; destination: string }> {
  const root = await mkdtemp(join(tmpdir(), "stewardsync-export-test-"));
  temporaryDirectories.push(root);
  const source = join(root, "source");
  const destination = join(root, "destination");
  await mkdir(join(source, "users"), { recursive: true });
  await mkdir(join(source, "userSessions"), { recursive: true });
  await writeFile(join(source, "generated_schema.jsonl"), "schema\n");
  await writeFile(join(source, "users", "documents.jsonl"), `${JSON.stringify({
    _id: "users:1",
    _creationTime: 1,
    name: "Alice Example",
    avatarUrl: "https://cdn.example/avatar.png",
    discordId: "123456789012345678",
    discordUsername: "alice",
    roleId: "roles:driver",
    officialName: "Alice Example",
    note: "private note",
    createdAt: 1,
  })}\n`);
  await writeFile(join(source, "userSessions", "documents.jsonl"), `${JSON.stringify({
    _id: "userSessions:1",
    _creationTime: 1,
    token: "raw-session-token",
  })}\n`);
  return { source, destination };
}

it("redacts user identity and excludes credential tables", async () => {
  const { source, destination } = await fixture();
  await sanitizeConvexExport(source, destination);

  const user = JSON.parse((await readFile(join(destination, "users", "documents.jsonl"), "utf8")).trim());
  expect(user.name).toBe("[DEV USER 1]");
  expect(user.discordId).toBeUndefined();
  expect(user.discordUsername).toBeUndefined();
  expect(user.avatarUrl).toBeUndefined();
  expect(user.note).toBeUndefined();
  await expect(readFile(join(destination, "userSessions", "documents.jsonl"))).rejects.toThrow();
  expect(await readFile(join(destination, "users", "generated_schema.jsonl"), "utf8")).toBe('"uniform"\n');
  await expect(readFile(join(destination, "generated_schema.jsonl"))).rejects.toThrow();
});

it("fails closed when an export contains an unknown table", async () => {
  const { source, destination } = await fixture();
  await mkdir(join(source, "unexpected"));
  await expect(sanitizeConvexExport(source, destination)).rejects.toThrow("unknown export directory unexpected");
});

it("fails closed when a known table contains an unknown field", async () => {
  const { source, destination } = await fixture();
  const usersPath = join(source, "users", "documents.jsonl");
  const user = JSON.parse((await readFile(usersPath, "utf8")).trim());
  user.futureSensitiveField = "must not silently copy";
  await writeFile(usersPath, `${JSON.stringify(user)}\n`);
  await expect(sanitizeConvexExport(source, destination)).rejects.toThrow("unknown field users.futureSensitiveField");
});

it("filters root metadata, omits storage, and preserves shardedCounter documents safely", async () => {
  const { source, destination } = await fixture();
  await mkdir(join(source, "_tables"), { recursive: true });
  await mkdir(join(source, "_storage"), { recursive: true });
  await mkdir(join(source, "_components", "shardedCounter", "counters"), { recursive: true });
  await writeFile(join(source, "README.md"), "production details must not be copied\n");
  await writeFile(join(source, "_storage", "documents.jsonl"), "{\"secret\":true}\n");
  await writeFile(join(source, "_tables", "documents.jsonl"), `${JSON.stringify({
    name: "users", id: 1,
  })}\n${JSON.stringify({
    name: "userSessions", id: 2,
  })}\n`);
  await writeFile(join(source, "_components", "shardedCounter", "counters", "documents.jsonl"), `${JSON.stringify({
    _id: "counter:1", _creationTime: 1, name: "reportId", value: 4, shard: 0,
  })}\n`);
  await sanitizeConvexExport(source, destination);
  const tables = (await readFile(join(destination, "_tables", "documents.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  expect(tables).toHaveLength(1);
  expect(tables[0].name).toBe("users");
  expect(await readFile(join(destination, "_components", "shardedCounter", "counters", "documents.jsonl"), "utf8")).toContain('"name":"reportId"');
  await expect(readFile(join(destination, "_storage", "documents.jsonl"))).rejects.toThrow();
});

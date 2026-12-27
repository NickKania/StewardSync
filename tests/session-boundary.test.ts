import { expect, it } from "bun:test";
import { api } from "../convex/_generated/api";
import { list as series, listActiveForUser, create } from "../convex/series";
import { authorizeSimGridImport } from "../convex/actions";
import { updateRole } from "../convex/users";
import { sessionArguments } from "../src/app/core/services/session-arguments";
import { SESSION_TOKEN, withSession } from "./session";

it("requires a credential validator on every public Convex database operation and action", async () => {
  const missing: string[] = [];
  const directory = new URL("../convex/", import.meta.url).pathname;
  let checked = 0;
  for await (const file of new Bun.Glob("**/*.ts").scan(directory)) {
    if (file.startsWith("_generated/") || file.endsWith(".test.ts") || file === "convex.config.ts") continue;
    const mod = await import(directory + file);
    for (const [name, fn] of Object.entries(mod)) {
      if (typeof fn !== "function" || !("isPublic" in fn) || !fn.isPublic ||
          !("exportArgs" in fn) || typeof fn.exportArgs !== "function") continue;
      if (file === "testMode.ts") continue; // Independently gated by flag and loopback origin.
      const args = JSON.parse(fn.exportArgs()).value;
      const field = file === "auth.ts" && name === "createDiscordSession" ? args.discordAccessToken : args.sessionToken;
      if (field?.optional !== false || field.fieldType.type !== "string") missing.push(file + ":" + name);
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(130);
  expect(missing).toEqual([]);
});

it("rejects missing or mismatched sessions before protected data access", async () => {
  const denied = () => { throw new Error("Unexpected domain operation"); };
  const ctx = withSession({ db: { query: denied, patch: denied, insert: denied } });
  await expect(series._handler(ctx, {})).rejects.toThrow(/session/i);
  const wrong = { sessionToken: SESSION_TOKEN, currentUserId: "someone-else" };
  await expect(create._handler(ctx, wrong)).rejects.toThrow("Unauthorized");
  await expect(updateRole._handler(ctx, wrong)).rejects.toThrow("Unauthorized");
  await expect(authorizeSimGridImport._handler(ctx, wrong)).rejects.toThrow("Unauthorized");
  await expect(listActiveForUser._handler(ctx, { sessionToken: SESSION_TOKEN, userId: "other" })).rejects.toThrow("Unauthorized");
});

it("forwards only the intended session and strips it before writing documents", async () => {
  const args = { currentUserId: "actor", name: "Series" };
  expect(() => sessionArguments(api.series.create, args, null)).toThrow(/session/i);
  const input = sessionArguments(api.series.create, args, SESSION_TOKEN);
  expect(input).toEqual({ ...args, sessionToken: SESSION_TOKEN });
  expect(args).not.toHaveProperty("sessionToken");
  expect(sessionArguments(api.testMode.getStatus, {}, SESSION_TOKEN)).toEqual({});
  expect(sessionArguments(api.auth.createDiscordSession, { discordAccessToken: "oauth" }, SESSION_TOKEN))
    .toEqual({ discordAccessToken: "oauth" });
  expect(sessionArguments(api.auth.revokeSession, { sessionToken: "previous" }, SESSION_TOKEN))
    .toEqual({ sessionToken: "previous" });
  const documents: object[] = [];
  const ctx = withSession({ db: {
    insert: async (_table: string, row: object) => { documents.push(row); return "series"; },
  } });
  await create._handler(ctx, input);
  expect(documents).toHaveLength(1);
  expect(documents[0]).not.toHaveProperty("sessionToken");
});

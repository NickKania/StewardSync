import { afterEach, describe, expect, it } from "bun:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { authorizeSimGridImport, importDriversFromSimGrid, runDriverImport } from "./actions";
import { SESSION_TOKEN, withSession } from "../tests/session";
import { importOrUpdateDriver } from "./drivers";

const originalFetch = globalThis.fetch;
const originalApiKey = process.env["SIMGRID_API_KEY"];
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) delete process.env["SIMGRID_API_KEY"];
  else process.env["SIMGRID_API_KEY"] = originalApiKey;
});

interface ImportOptions {
  discordUnavailable?: boolean;
  sessionToken?: string;
  actorId?: string;
  role?: string;
  scheduled?: boolean;
}

function createImport(options: ImportOptions = {}) {
  process.env["SIMGRID_API_KEY"] = "test-key";
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    return new Response([
      "username,real name,car number", "jane,Jane Smith,12", "john,John Smith,34",
    ].join("\n"));
  }) as typeof fetch;
  const calls: Array<{ name: string; args: unknown }> = [];
  const nicknameSync = { updated: 1, unchanged: 1, skipped: 0, failed: 0, errors: [] };
  const session = withSession({ db: {} }, options.actorId ?? "manager", options.role);
  const ctx = {
    runQuery: async (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
      calls.push({ name: getFunctionName(reference), args });
      const query = authorizeSimGridImport as unknown as {
        _handler: (context: typeof session, args: unknown) => Promise<null>;
      };
      return query._handler(session, args);
    },
    runMutation: async (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
      const name = getFunctionName(reference);
      calls.push({ name, args });
      return name === "drivers:markInactiveDrivers"
        ? { markedInactive: 1 }
        : { action: "updated", driverId: `driver-${calls.filter((call) => call.name === name).length}` };
    },
    runAction: async (reference: Parameters<typeof getFunctionName>[0], args: unknown): Promise<unknown> => {
      const name = getFunctionName(reference);
      calls.push({ name, args });
      if (name === "actions:runDriverImport") {
        return invoke(runDriverImport, args);
      }
      if (options.discordUnavailable) throw new Error("Discord unavailable");
      return nicknameSync;
    },
  };
  function invoke(registeredAction: unknown, args: unknown): Promise<Record<string, unknown>> {
    const action = registeredAction as {
      _handler: (context: typeof ctx, args: unknown) => Promise<Record<string, unknown>>;
    };
    return action._handler(ctx, args);
  }
  return {
    calls, requests, nicknameSync,
    run: () => invoke(options.scheduled ? runDriverImport : importDriversFromSimGrid, {
      championshipId: "series-1", simgridChampionshipId: "123",
      ...(options.scheduled ? {} : {
        currentUserId: "manager", sessionToken: options.sessionToken ?? SESSION_TOKEN,
      }),
    }),
  };
}

describe("Driver import Discord integration", () => {
  for (const sessionToken of ["", "invalid-token"]) {
    it(`rejects a ${sessionToken ? "bad" : "missing"} session before reading the roster`, async () => {
      const test = createImport({ sessionToken });
      await expect(test.run()).rejects.toThrow(/sign in with Discord/i);
      expect(test.requests).toEqual([]);
      expect(test.calls.map(call => call.name)).toEqual(["actions:authorizeSimGridImport"]);
    });
  }

  it("rejects a spoofed league-manager ID even with a valid session", async () => {
    const test = createImport({ actorId: "discord-driver" });
    await expect(test.run()).rejects.toThrow("Unauthorized");
    expect(test.calls.map((call) => call.name)).toEqual(["actions:authorizeSimGridImport"]);
    expect(test.requests).toHaveLength(0);
  });

  for (const role of ["driver", "steward", "head_steward"]) {
    it(`rejects a verified ${role} before importing or renaming`, async () => {
      const test = createImport({ role });
      await expect(test.run()).rejects.toThrow("Unauthorized");
      expect(test.calls.map((call) => call.name)).toEqual(["actions:authorizeSimGridImport"]);
      expect(test.requests).toHaveLength(0);
    });
  }

  it("allows verified event managers to import", async () => {
    const test = createImport({ role: "event_manager" });
    const result = await test.run();
    expect(result["success"]).toBe(true);
  });

  it("verifies league managers, then syncs once after all roster updates", async () => {
    const test = createImport();
    const result = await test.run();
    expect(test.calls.map((call) => call.name)).toEqual([
      "actions:authorizeSimGridImport", "actions:runDriverImport",
      "drivers:importOrUpdateDriver", "drivers:importOrUpdateDriver",
      "drivers:markInactiveDrivers", "driverNicknameDiscord:syncForSeries",
    ]);
    expect(test.calls[1].args).toEqual({ championshipId: "series-1", simgridChampionshipId: "123", changedByUserId: "manager" });
    expect(test.calls[4].args).toEqual({ championshipId: "series-1", activeDriverIds: ["driver-1", "driver-2"] });
    expect(test.calls[5].args).toEqual({ championshipId: "series-1", changedByUserId: "manager" });
    expect(result["success"]).toBe(true);
    expect(result["nicknameSync"]).toEqual(test.nicknameSync);
  });

  it("allows internal scheduled imports without an interactive Discord credential", async () => {
    const test = createImport({ scheduled: true });
    expect((await test.run())["success"]).toBe(true);
    expect(test.requests).toHaveLength(1);
    expect(test.requests[0]).toContain("thesimgrid.com");
    expect(test.calls.at(-1)?.name).toBe("driverNicknameDiscord:syncForSeries");
  });

  it("preserves a successful roster import when Discord sync cannot run", async () => {
    const result = await createImport({ discordUnavailable: true }).run();
    expect(result["success"]).toBe(true);
    expect(result["imported"]).toBe(2);
    expect(result["nicknameSync"]).toMatchObject({
      failed: 1, errors: ["Discord nickname sync could not run: Discord unavailable"],
    });
  });
});

const csv = `Username,Real Name,Car Class
a,Alice,GT3
b,Bob,gt3
c,Carol,
d,Dan,GT3
e,Eve,gt3`;

it("passes exact nonblank class names in driver writes without extra mutations", async () => {
  process.env["SIMGRID_API_KEY"] = "test-key";
  globalThis.fetch = (async () => new Response(csv)) as typeof fetch;

  const calls: unknown[] = [];
  const ctx = {
    async runAction() { return { updated: 0, unchanged: 0, skipped: 5, failed: 0, errors: [] }; },
    async runMutation(ref: FunctionReference<"mutation", "internal">, args: Record<string, unknown>) {
      const name = getFunctionName(ref);
      switch (name) {
        case "drivers:importOrUpdateDriver":
          calls.push([name, args.username, args.driverClassName]);
          return { action: "created", driverId: args.username };
        case "drivers:markInactiveDrivers":
          calls.push([name, args.activeDriverIds]);
          return { markedInactive: 0 };
        default:
          throw new Error(`Unexpected mutation ${name}`);
      }
    },
  };
  const action = runDriverImport as unknown as {
    _handler(context: typeof ctx, args: { championshipId: string; simgridChampionshipId: string }): Promise<unknown>;
  };
  const result = await action._handler(ctx, { championshipId: "series", simgridChampionshipId: "1" });
  expect(result).toMatchObject({ success: true, imported: 5 });
  expect(calls).toEqual([
    ["drivers:importOrUpdateDriver", "a", "GT3"],
    ["drivers:importOrUpdateDriver", "b", "gt3"],
    ["drivers:importOrUpdateDriver", "c", undefined],
    ["drivers:importOrUpdateDriver", "d", "GT3"],
    ["drivers:importOrUpdateDriver", "e", "gt3"],
    ["drivers:markInactiveDrivers", ["a", "b", "c", "d", "e"]],
  ]);
});

it("resolves the current class inside each driver write, including after deletion", async () => {
  let currentClass: { _id: string } | undefined;
  let classCount = 0;
  const assignments: unknown[] = [];
  const ctx = {
    db: {
      query(table: string) {
        expect(table).toBe("driverClasses");
        return { withIndex: () => ({ first: async () => currentClass }) };
      },
      async insert(table: string, fields: Record<string, unknown>) {
        if (table === "driverClasses") {
          expect(fields).toMatchObject({ seriesId: "series", className: "GT3" });
          currentClass = { _id: `class-${++classCount}` };
          return currentClass._id;
        }
        expect(table).toBe("drivers");
        assignments.push(fields.driverClassId);
        return `driver-${assignments.length}`;
      },
    },
  };
  const mutation = importOrUpdateDriver as unknown as {
    _handler(context: typeof ctx, args: Record<string, string>): Promise<unknown>;
  };
  const driver = { championshipId: "series", driverName: "Alice", driverClassName: "GT3" };
  await mutation._handler(ctx, driver);
  await mutation._handler(ctx, { ...driver, driverName: "Bob" });
  // Simulate the prior drivers and class having been removed between transactions.
  currentClass = undefined;
  await mutation._handler(ctx, driver);
  expect(assignments).toEqual(["class-1", "class-1", "class-2"]);
});

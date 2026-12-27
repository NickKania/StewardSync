import { afterEach, expect, it } from "bun:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { importDriversFromSimGrid, runDriverImport } from "./actions";
import { importOrUpdateDriver } from "./drivers";

const csv = `Username,Real Name,Car Class
a,Alice,GT3
b,Bob,gt3
c,Carol,
d,Dan,GT3
e,Eve,gt3`;

const originalFetch = globalThis.fetch;
const originalApiKey = process.env["SIMGRID_API_KEY"];

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) delete process.env["SIMGRID_API_KEY"];
  else process.env["SIMGRID_API_KEY"] = originalApiKey;
});

it("passes exact nonblank class names in driver writes without extra mutations", async () => {
  process.env["SIMGRID_API_KEY"] = "test-key";
  globalThis.fetch = (async () => new Response(csv)) as typeof fetch;

  const calls: unknown[] = [];
  const ctx = {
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

it("rejects nonnumeric championship IDs before dispatch or authenticated fetch", async () => {
  process.env["SIMGRID_API_KEY"] = "test-key";
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    return new Response(csv);
  }) as typeof fetch;
  const ctx = {
    runQuery: async () => {},
    runAction: async () => { requests++; },
  };
  type ImportAction = {
    _handler(context: typeof ctx, args: Record<string, string>): Promise<unknown>;
  };
  for (const simgridChampionshipId of ["", "../1", "1/2", "1?x", "1#x", " 1", "1\n", "1%2F2", "1a"]) {
    const args = { currentUserId: "manager", sessionToken: "token", championshipId: "series", simgridChampionshipId };
    for (const action of [importDriversFromSimGrid, runDriverImport]) {
      await expect((action as unknown as ImportAction)._handler(ctx, args))
        .rejects.toThrow("SimGrid championship ID must contain only digits");
    }
  }
  expect(requests).toBe(0);
});

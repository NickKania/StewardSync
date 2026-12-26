import { afterEach, expect, it } from "bun:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { runDriverImport } from "./actions";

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

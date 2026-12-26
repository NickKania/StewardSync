import { describe, expect, it } from "bun:test";

import { importOrUpdateDriver, markInactiveDrivers } from "./drivers";

interface TestDriver {
  _id: string;
  championshipId?: string;
  driverNumber?: number;
  driverName: string;
  username?: string;
  steamId?: string;
  isActive?: boolean;
  [key: string]: unknown;
}

interface IndexFilter {
  eq(field: string, value: unknown): IndexFilter;
}

function createTestContext(initialDrivers: TestDriver[] = []) {
  const drivers = initialDrivers.map((driver) => ({ ...driver }));
  const classes: Record<string, unknown>[] = [];
  let nextId = drivers.length + 1;

  const db = {
    query(tableName: string) {
      const rows = tableName === "drivers" ? drivers : tableName === "driverClasses" ? classes : [];
      return {
        withIndex(_indexName: string, buildFilter: (query: IndexFilter) => unknown) {
          let matches = rows;
          function eq(field: string, value: unknown): IndexFilter {
            matches = matches.filter((row) => row[field] === value);
            return filter;
          }
          const filter = { eq };
          buildFilter(filter);
          return {
            collect: async () => matches,
            first: async () => matches[0] ?? null,
          };
        },
        collect: async () => rows,
      };
    },
    async insert(tableName: string, value: Omit<TestDriver, "_id">) {
      if (tableName === "driverClasses") {
        const id = `class-${nextId++}`;
        classes.push({ _id: id, ...value });
        return id;
      }
      const id = `driver-${nextId++}`;
      drivers.push({ _id: id, ...value });
      return id;
    },
    async patch(id: string, value: Partial<TestDriver>) {
      const driver = drivers.find((candidate) => candidate._id === id);
      if (!driver) throw new Error(`Driver ${id} not found`);
      Object.assign(driver, value);
    },
  };

  return { ctx: { db }, drivers, classes };
}

describe("SimGrid driver imports", () => {
  it("resolves the current class ID on each write, including after deletion", async () => {
    const { ctx, drivers, classes } = createTestContext();
    const mutation = importOrUpdateDriver as unknown as {
      _handler(context: typeof ctx, args: Record<string, string>): Promise<unknown>;
    };
    const driver = { championshipId: "series-1", driverName: "Alice", username: "alice" };
    const classified = { ...driver, driverClassName: "GT3" };
    await mutation._handler(ctx, classified);
    const originalId = drivers[0].driverClassId;
    expect(classes).toEqual([expect.objectContaining({
      _id: originalId, seriesId: "series-1", className: "GT3",
    })]);

    await mutation._handler(ctx, { ...driver, username: "bob", driverClassName: "GT3" });
    expect(drivers[1].driverClassId).toBe(originalId);
    await mutation._handler(ctx, driver);
    await mutation._handler(ctx, { ...driver, username: "bob", driverClassId: "manual" });
    expect(drivers[0].driverClassId).toBeUndefined();
    expect(drivers[1].driverClassId).toBe("manual");
    classes.pop();

    await mutation._handler(ctx, classified);
    expect(drivers[0].driverClassId).toBe(classes[0]._id);
    expect(drivers[0].driverClassId).not.toBe(originalId);
  });

  it("creates a driver without a car number", async () => {
    const { ctx, drivers } = createTestContext();

    const result = await (importOrUpdateDriver as any)._handler(ctx, {
      championshipId: "series-1",
      driverName: "Shane Dodger",
      username: "sierraalpha91",
      steamId: "76561198068906627",
    });

    expect(result.action).toBe("created");
    expect(drivers).toHaveLength(1);
    expect(drivers[0].driverNumber).toBeUndefined();
  });

  it("matches by Steam ID and preserves a manually assigned number", async () => {
    const { ctx, drivers } = createTestContext([
      {
        _id: "driver-1",
        championshipId: "series-1",
        driverNumber: 91,
        driverName: "Old Name",
        steamId: "76561198068906627",
      },
    ]);

    const result = await (importOrUpdateDriver as any)._handler(ctx, {
      championshipId: "series-1",
      driverName: "Shane Dodger",
      username: "sierraalpha91",
      steamId: "76561198068906627",
    });

    expect(result).toEqual({ action: "updated", driverId: "driver-1" });
    expect(drivers).toHaveLength(1);
    expect(drivers[0].driverNumber).toBe(91);
    expect(drivers[0].driverName).toBe("Shane Dodger");
  });

  it("marks numberless drivers inactive by document ID", async () => {
    const { ctx, drivers } = createTestContext([
      {
        _id: "driver-1",
        championshipId: "series-1",
        driverName: "Active Driver",
        isActive: true,
      },
      {
        _id: "driver-2",
        championshipId: "series-1",
        driverName: "Withdrawn Driver",
        isActive: true,
      },
    ]);

    const result = await (markInactiveDrivers as any)._handler(ctx, {
      championshipId: "series-1",
      activeDriverIds: ["driver-1"],
    });

    expect(result).toEqual({ markedInactive: 1 });
    expect(drivers[0].isActive).toBe(true);
    expect(drivers[1].isActive).toBe(false);
  });
});

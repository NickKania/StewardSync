import { describe, expect, it } from "bun:test";

import { importOrUpdateDriver, markInactiveDrivers } from "./drivers";

interface TestDriver {
  _id: string;
  championshipId?: string;
  driverNumber?: number;
  driverName: string;
  username?: string;
  userId?: string;
  steamId?: string;
  isActive?: boolean;
  [key: string]: unknown;
}

function createTestContext(initialDrivers: TestDriver[] = []) {
  const drivers = initialDrivers.map((driver) => ({ ...driver }));
  const users = Array.from({ length: 64 }, (_, i) => ({
    _id: `user-${i}`,
    discordUsername: `racer${i}`,
    officialName: undefined as string | undefined,
  }));
  const reads = { userDocuments: 0 };
  let nextId = drivers.length + 1;

  const db = {
    query(tableName: string) {
      if (tableName === "users") {
        return {
          collect: async () => {
            reads.userDocuments += users.length;
            return users;
          },
        };
      }
      if (tableName !== "drivers") {
        throw new Error(`Unexpected table ${tableName}`);
      }
      return {
        withIndex(
          _indexName: string,
          buildFilter: (query: {
            eq: (field: string, value: unknown) => {
              field: string;
              value: unknown;
            };
          }) => { field: string; value: unknown },
        ) {
          const filter = buildFilter({
            eq: (field, value) => ({ field, value }),
          });
          return {
            collect: async () =>
              drivers.filter((row) => row[filter.field] === filter.value),
          };
        },
        collect: async () => drivers,
      };
    },
    async insert(_tableName: string, value: Omit<TestDriver, "_id">) {
      const id = `driver-${nextId++}`;
      drivers.push({ _id: id, ...value });
      return id;
    },
    async get(id: string) {
      const user = users.find((candidate) => candidate._id === id);
      if (user) reads.userDocuments++;
      return user ?? drivers.find((driver) => driver._id === id);
    },
    async patch(id: string, value: Partial<TestDriver>) {
      const row = [...drivers, ...users].find(
        (candidate) => candidate._id === id,
      );
      if (!row) throw new Error(`Document ${id} not found`);
      Object.assign(row, value);
    },
  };

  return { ctx: { db }, drivers, users, reads };
}

const importDriver = (importOrUpdateDriver as unknown as {
  _handler: (
    ctx: ReturnType<typeof createTestContext>["ctx"],
    args: Pick<TestDriver, "driverName" | "username" | "steamId"> & {
      championshipId: string;
    },
  ) => Promise<{ action: string; driverId: string }>;
})._handler;

describe("SimGrid driver imports", () => {
  const incoming = {
    championshipId: "series-1",
    driverName: "Shane Dodger",
    username: "@Racer63",
    steamId: "76561198068906627",
  };

  for (const championshipId of ["series-1", undefined]) {
    const branch = championshipId ? "same-championship" : "unassigned";
    const driver = {
      _id: "driver-1",
      championshipId,
      driverName: "Old Name",
      steamId: incoming.steamId,
      driverNumber: 91,
      isActive: false,
    };

    it(`updates a linked ${branch} driver without reading users`, async () => {
      const { ctx, drivers, users, reads } = createTestContext([
        { ...driver, userId: "user-0" },
      ]);

      expect(await importDriver(ctx, incoming)).toEqual({
        action: "updated",
        driverId: driver._id,
      });
      expect(drivers[0]).toMatchObject({
        ...incoming,
        officialName: "S. Dodger",
        driverNumber: 91,
        isActive: true,
        userId: "user-0",
      });
      expect(users[63].officialName).toBeUndefined();
      expect(reads.userDocuments).toBe(0);
    });

    it(`links an unlinked ${branch} driver by Discord username`, async () => {
      const { ctx, drivers, users } = createTestContext([driver]);
      await importDriver(ctx, incoming);
      expect(drivers[0].userId).toBe("user-63");
      expect(users[63].officialName).toBe(incoming.driverName);
    });
  }

  it("creates a driver without a car number", async () => {
    const { ctx, drivers, users } = createTestContext();

    const result = await importDriver(ctx, incoming);

    expect(result.action).toBe("created");
    expect(drivers).toHaveLength(1);
    expect(drivers[0].driverNumber).toBeUndefined();
    expect(drivers[0].userId).toBe("user-63");
    expect(users[63].officialName).toBe(incoming.driverName);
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

    const result = await importDriver(ctx, {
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

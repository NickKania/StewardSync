import { expect, test } from "bun:test";
import { asActor } from "../tests/session";
import { list, listDashboardLinks } from "./drivers";

test.each(["driver", "steward"])(
  "%s dashboard reads only session links in creation order, including repeated and missing series",
  async (role) => {
    const userId = "users:1";
    const drivers = Array.from({ length: 1000 }, (_, i) => ({
      _id: `drivers:${i}`,
      _creationTime: i,
      createdAt: i,
      driverName: `Driver ${i}`,
      userId: [2, 10, 50, 100].includes(i)
        ? userId
        : i % 2
          ? "users:2"
          : undefined,
      championshipId:
        i === 50 ? undefined : i === 100 ? "series:2" : "series:1",
    }));
    const byUser = new Map<string, typeof drivers>();
    for (const driver of drivers) {
      if (!driver.userId) continue;
      if (!byUser.has(driver.userId)) byUser.set(driver.userId, []);
      byUser.get(driver.userId)!.push(driver);
    }

    let reads = 0;
    const selection = (rows: typeof drivers) => ({
      collect: async () => {
        reads += rows.length;
        return rows;
      },
    });
    function eq(field: string, value: string) {
      expect(field).toBe("userId");
      return value;
    }
    const ctx = {
      db: {
        query(table: string) {
          expect(table).toBe("drivers");
          return {
            ...selection(drivers),
            withIndex(name: string, range: (q: { eq: typeof eq }) => string) {
              expect(name).toBe("by_user_id");
              return selection(byUser.get(range({ eq })) ?? []);
            },
          };
        },
      },
    };

    const before = await asActor(list, userId, role)._handler(ctx, {});
    expect(reads).toBe(role === "driver" ? 4 : 1000);
    reads = 0;
    const links = await asActor(listDashboardLinks, userId, role)._handler(
      ctx,
      {},
    );
    expect(reads).toBe(4);
    expect(links).toEqual([
      { _id: "drivers:2", championshipId: "series:1" },
      { _id: "drivers:10", championshipId: "series:1" },
      { _id: "drivers:50" },
      { _id: "drivers:100", championshipId: "series:2" },
    ]);
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    expect(bytes(links)).toBeLessThan(bytes(before));

    reads = 0;
    expect(
      await asActor(listDashboardLinks, "users:3", role)._handler(ctx, {}),
    ).toEqual([]);
    expect(reads).toBe(0);
  },
);

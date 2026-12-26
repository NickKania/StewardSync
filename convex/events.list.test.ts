import { expect, it, mock } from "bun:test";
import { list } from "./events";

it("reads each series once per list query and keeps visible events in date order", async () => {
  const active = { _id: "active", name: "GT", isActive: true, description: "Sprint" };
  const legacy = { _id: "legacy", name: "Touring" };
  const inactive = { _id: "inactive", name: "Cup", isActive: false };
  const series = [active, legacy, inactive];
  const ids = ["active", "inactive", "missing", "legacy", "active", "missing", "inactive", "legacy"];
  const events = ids.map((seriesId, index) => ({
    _id: `event-${index}`,
    seriesId,
    eventNumber: index + 1,
    trackName: `Track ${index}`,
    eventDate: index * 86_400_000,
    createdAt: 0,
  }));

  const get = mock(async (id: string) => series.find(row => row._id === id) ?? null);
  const order = mock((_direction: string) => ({ collect: async () => events }));
  const withIndex = mock((_index: string) => ({ order }));
  const ctx = { db: { query: () => ({ withIndex }), get } };
  const query = list as unknown as { _handler(context: typeof ctx, args: Record<string, never>): Promise<unknown> };

  expect(await query._handler(ctx, {})).toEqual([
    { ...events[0], series: active },
    { ...events[3], series: legacy },
    { ...events[4], series: active },
    { ...events[7], series: legacy },
  ]);
  expect(withIndex).toHaveBeenCalledWith("by_date");
  expect(order).toHaveBeenCalledWith("asc");
  expect(get).toHaveBeenCalledTimes(4);

  series[0] = { ...active, isActive: false };
  expect(await query._handler(ctx, {})).toEqual([
    { ...events[3], series: legacy },
    { ...events[7], series: legacy },
  ]);
  expect(get).toHaveBeenCalledTimes(8);
});

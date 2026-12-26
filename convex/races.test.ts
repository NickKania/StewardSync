import { expect, it, mock } from "bun:test";
import { list, reportFilterOptions } from "./races";

it("reads only the selected event's races and keeps creation order for ties", async () => {
  const events = Array.from({ length: 100 }, (_, i) => ({
    _id: `event-${i}`, _creationTime: i, seriesId: "series", eventNumber: i + 1,
    trackName: `Track ${i}`, eventDate: 1750000000000 + i, createdAt: i,
  }));
  const races = events.flatMap(({ _id: eventId }, i) =>
    [" Zulu ", undefined, "Alpha"].map((sessionName, j) => ({
      _id: `${eventId}-race-${j}`, eventId, _creationTime: i * 3 + j, createdAt: i * 3 + j,
      raceNumber: j === 1 ? 1 : 2, sessionName,
    })),
  );
  const get = mock(async (id: string) => events.find((event) => event._id === id));
  const eq = mock((_field: string, value: string) => value);
  const withIndex = mock((_index: string, bound: (q: { eq: typeof eq }) => string) => {
    const eventId = bound({ eq });
    return { collect: async () => races.filter((race) => race.eventId === eventId) };
  });
  const collect = mock(async () => races);
  const db = { query: () => ({ collect, withIndex }), get };
  type Handler = { _handler(ctx: { db: typeof db }, args: { eventId?: string }): Promise<unknown[]> };
  const before = await (list as unknown as Handler)._handler({ db }, {});
  expect(before).toHaveLength(300);
  expect(get).toHaveBeenCalledTimes(300);
  get.mockClear();
  collect.mockClear();

  const after = await (reportFilterOptions as unknown as Handler)._handler({ db }, { eventId: "event-5" });
  expect(withIndex.mock.calls[0][0]).toBe("by_event");
  expect(eq.mock.calls).toEqual([["eventId", "event-5"]]);
  expect(collect).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
  expect(after).toEqual([
    { value: "event-5-race-1", label: "Race 1" },
    { value: "event-5-race-0", label: "Zulu" },
    { value: "event-5-race-2", label: "Alpha" },
  ]);
  const bytes = (rows: unknown[]) => new TextEncoder().encode(JSON.stringify(rows)).length;
  expect(bytes(after)).toBeLessThan(bytes(before));
});

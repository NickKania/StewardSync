import { expect, it, mock } from "bun:test";
import { asActor } from "../tests/session";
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
  const getEvent = mock(async (id: string) => events.find((event) => event._id === id));
  const eq = mock((_field: string, value: string) => value);
  const withIndex = mock((_index: string, bound: (q: { eq: typeof eq }) => string) => {
    const eventId = bound({ eq });
    return { collect: async () => races.filter((race) => race.eventId === eventId) };
  });
  const collect = mock(async () => races);
  const db = {
    query: () => ({ collect, withIndex }),
    get: (id: string) => id === "actor" ? { _id: id } : getEvent(id),
    normalizeId: (table: string, id: string) => table === "events" ? id : null,
  };
  const before = await asActor(list)._handler({ db }, {});
  expect(before).toHaveLength(300);
  expect(getEvent).toHaveBeenCalledTimes(300);
  getEvent.mockClear();
  collect.mockClear();

  const after = await asActor(reportFilterOptions)._handler({ db }, { eventId: "event-5" });
  expect(withIndex.mock.calls[0][0]).toBe("by_event");
  expect(eq.mock.calls).toEqual([["eventId", "event-5"]]);
  expect(collect).not.toHaveBeenCalled();
  expect(getEvent).not.toHaveBeenCalled();
  expect(after).toEqual([
    { value: "event-5-race-1", label: "Race 1" },
    { value: "event-5-race-0", label: "Zulu" },
    { value: "event-5-race-2", label: "Alpha" },
  ]);
  const bytes = (rows: unknown[]) => new TextEncoder().encode(JSON.stringify(rows)).length;
  expect(bytes(after)).toBeLessThan(bytes(before));
});

it("rejects malformed event links before querying races", async () => {
  const query = mock();
  const normalizeId = mock(() => null);
  const db = { query, normalizeId };
  const result = await asActor(reportFilterOptions)._handler({ db }, { eventId: "invalid" });
  expect(normalizeId).toHaveBeenCalledWith("events", "invalid");
  expect(query).not.toHaveBeenCalled();
  expect(result).toEqual([]);
});

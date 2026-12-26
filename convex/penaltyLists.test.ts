import { expect, it, mock } from "bun:test";
import { asActor } from "../tests/session";
import type { Id } from "./_generated/dataModel";
import { list } from "./penalties";
import * as seriesPenalties from "./seriesPenalties";

const rows = [
  { _id: "p2", seriesId: "s1" },
  { _id: "p3", seriesId: "s2" },
  { _id: "p1", seriesId: "s1" },
];
const thresholds = [
  { seriesPenaltyId: "p2", driverClassIds: ["b", "missing", "a", "b"] },
  { seriesPenaltyId: "p1", driverClassIds: ["a", "missing"] },
];
const joined = rows.map(row => ({ ...row, series: { _id: row.seriesId } }));
const detailed = [
  { ...joined[0], thresholds: [{ ...thresholds[0], driverClassObjects: [
    { _id: "b" }, { _id: "a" }, { _id: "b" },
  ] }] },
  { ...joined[1], thresholds: [] },
  { ...joined[2], thresholds: [{ ...thresholds[1], driverClassObjects: [{ _id: "a" }] }] },
];

function query(table: string) {
  const data: Record<string, unknown>[] = table === "seriesPenaltyThresholds" ? thresholds : rows;
  const eq = (field: string, value: string) => data.filter(row => row[field] === value);
  return {
    collect: async () => data,
    withIndex: (_index: string, bound: (q: { eq: typeof eq }) => unknown) => ({
      collect: async () => bound({ eq }),
    }),
  };
}

for (const [name, fn, args, expected, reads] of [
  ["penalties.list", asActor(list), {}, joined, 2],
  ["seriesPenalties.list", asActor(seriesPenalties.list), {}, detailed, 5],
  ["seriesPenalties.listBySeries", asActor(seriesPenalties.listBySeries), { seriesId: "s1" as Id<"series"> },
    [detailed[0], detailed[2]], 4],
] as const) {
  it(`${name} preserves join order and reads each referenced document once`, async () => {
    const get = mock(async (id: string) => id === "missing" ? null : { _id: id });
    const db = { query, get };
    const result = await fn._handler({ db }, args);
    expect(result).toEqual(expected);
    // asActor forwards the user lookup to get and handles session and role reads itself.
    const joins = get.mock.calls.filter(([id]) => id !== "actor");
    expect(joins).toHaveLength(reads);
  });
}

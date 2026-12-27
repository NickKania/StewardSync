import type { Doc, Id, TableNames } from "../convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../convex/_generated/server";
import { reportCounter } from "../convex/reportCounter";

type TestHook = (callback: () => void) => void;

export function useTestMode(beforeEach: TestHook, afterEach: TestHook) {
  let restore: () => void;
  beforeEach(() => {
    restore = enableTestMode();
  });
  afterEach(() => restore());
}

function enableTestMode() {
  const { inc, count } = reportCounter;
  let reportNumber = 0;
  reportCounter.inc = async () => {
    reportNumber++;
  };
  reportCounter.count = async () => reportNumber;

  const originalTestMode = process.env["STEWARDSYNC_TEST_MODE"];
  const originalCloudUrl = process.env["CONVEX_CLOUD_URL"];
  process.env["STEWARDSYNC_TEST_MODE"] = "true";
  process.env["CONVEX_CLOUD_URL"] = "http://127.0.0.1:3210";

  return () => {
    reportCounter.inc = inc;
    reportCounter.count = count;
    if (originalTestMode === undefined) delete process.env["STEWARDSYNC_TEST_MODE"];
    else process.env["STEWARDSYNC_TEST_MODE"] = originalTestMode;
    if (originalCloudUrl === undefined) delete process.env["CONVEX_CLOUD_URL"];
    else process.env["CONVEX_CLOUD_URL"] = originalCloudUrl;
  };
}

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type Predicate = (row: Row) => boolean;

type DbOperation = (id: string) => Promise<void>;

export function createInMemoryDb<T extends DbOperation = DbOperation>(
  wrap: (operation: DbOperation) => T = ((operation: DbOperation) => operation) as (
    operation: DbOperation,
  ) => T,
) {
  let nextId = 0;
  let reportNumber = 0;
  const rows = new Map<string, Row>();
  const tableOf = (id: string) => id.split(":")[0];

  const get = async (id: string) => rows.get(id) ?? null;
  const insert = async (table: string, data: Record<string, unknown>) => {
    const _creationTime = ++nextId;
    const _id = `${table}:${nextId}`;
    rows.set(_id, { ...data, _id, _creationTime });
    return _id;
  };
  const patch = async (id: string, changes: Record<string, unknown>) => {
    Object.assign(rows.get(id)!, changes);
  };
  const remove = wrap(async (id) => {
    rows.delete(id);
  });
  const cancel = wrap(async () => {});

  const query = (table: string) => {
    const predicates: Predicate[] = [];
    let direction = "asc";
    const current = () => {
      const matching = Array.from(rows.values()).filter(
        (row) =>
          tableOf(row._id) === table &&
          predicates.every((predicate) => predicate(row)),
      );
      return direction === "desc" ? matching.reverse() : matching;
    };
    const selection = {
      withIndex(_index: string, configure: (index: unknown) => void) {
        const index = {
          eq(field: string, value: unknown) {
            predicates.push((row) => row[field] === value);
            return index;
          },
        };
        configure(index);
        return selection;
      },
      filter(configure: (filter: unknown) => Predicate) {
        predicates.push(
          configure({
            field: (key: string) => (row: Row) => row[key],
            eq:
              (field: (row: Row) => unknown, value: unknown) => (row: Row) =>
                field(row) === value,
            lte:
              (field: (row: Row) => number, value: number) => (row: Row) =>
                field(row) <= value,
            or:
              (...options: Predicate[]) =>
              (row: Row) =>
                options.some((predicate) => predicate(row)),
          }),
        );
        return selection;
      },
      order(sort: string) {
        direction = sort;
        return selection;
      },
      collect: async () => current(),
      first: async () => current()[0] ?? null,
      unique: async () => {
        const matches = current();
        if (matches.length > 1) throw new Error("Expected unique index");
        return matches[0] ?? null;
      },
    };
    return selection;
  };

  reportCounter.inc = async () => {
    reportNumber++;
  };
  reportCounter.count = async () => reportNumber;

  const ctx = {
    db: {
      get,
      insert,
      patch,
      delete: remove,
      query,
      normalizeId: (table: string, id: string) =>
        tableOf(id) === table ? id : null,
      system: { get: (_table: string, id: string) => get(id) },
    },
    scheduler: { cancel },
  } as unknown as MutationCtx & QueryCtx;

  return {
    ctx,
    rows,
    patch,
    remove,
    cancel,
    query,
    get: get as <Table extends TableNames>(id: Id<Table>) => Promise<Doc<Table> | null>,
    insert: insert as <Table extends TableNames>(
      table: Table,
      data: Omit<Doc<Table>, "_id" | "_creationTime">,
    ) => Promise<Id<Table>>,
  };
}

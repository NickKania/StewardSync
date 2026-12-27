import type { RegisteredMutation, RegisteredQuery } from "convex/server";
import type { MutationCtx } from "../convex/_generated/server";

export const SESSION_TOKEN = "ss_sess_" + "ab".repeat(32);
const SESSION_ROLE = "fixture-session-role";

/** Add a real session lookup to small handler fixtures without replacing their domain records. */
export function withSession<Ctx extends { db: object }>(ctx: Ctx, userId = "actor", role = "league_manager"): Ctx {
  const now = Date.now();
  const db = new Proxy(ctx.db, {
    get(target, key) {
      const original = Reflect.get(target, key);
      if (key === "query") return (table: string) => {
        if (table !== "userSessions") return original.call(target, table);
        return {
          withIndex: () => ({
            unique: async () => ({
              _id: "fixture-session", userId, createdAt: now, lastUsedAt: now, expiresAt: now + 900_000,
            }),
          }),
        };
      };
      if (key === "get") return async (id: string) => {
        if (id === SESSION_ROLE) return { _id: id, name: role };
        if (id === userId) {
          const user = await original?.call(target, id);
          return { ...user, _id: id, roleId: SESSION_ROLE };
        }
        return original.call(target, id);
      };
      return original;
    },
  });
  return { ...ctx, db };
}

/** Convex exposes _handler at runtime but omits it from the published declarations. */
type Endpoint = { isQuery: true } | { isMutation: true };
type Handler<T> = T extends RegisteredQuery<infer _Visibility, infer A, infer R>
  ? (ctx: MutationCtx, args: A) => R
  : T extends RegisteredMutation<infer _Visibility, infer A, infer R>
    ? (ctx: MutationCtx, args: A) => R
    : never;

export function testHandler<T extends Endpoint>(endpoint: T): Handler<T> {
  return (endpoint as unknown as { _handler: Handler<T> })._handler;
}

export function asActor<T extends Endpoint & { isPublic: true }>(
  endpoint: T,
  userId = "actor",
  role = "league_manager",
) {
  type Args = Omit<Parameters<Handler<T>>[1], "sessionToken">;
  return {
    _handler(ctx: { db: object }, args: Args) {
      const session = withSession(ctx, userId, role) as MutationCtx;
      return testHandler(endpoint)(session, {
        ...args,
        sessionToken: SESSION_TOKEN,
      }) as ReturnType<Handler<T>>;
    },
  };
}

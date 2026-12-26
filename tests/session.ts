import type { RegisteredMutation, RegisteredQuery } from "convex/server";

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

export function asActor<A extends Record<string, unknown>, R>(
  endpoint: RegisteredQuery<"public", A, R> | RegisteredMutation<"public", A, R>,
  userId = "actor",
  role = "league_manager",
) {
  return {
    _handler(ctx: { db: object }, args: Omit<A, "sessionToken">) {
      return endpoint._handler(withSession(ctx, userId, role) as never, { ...args, sessionToken: SESSION_TOKEN } as A);
    },
  };
}

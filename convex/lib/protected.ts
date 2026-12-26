import { v, type ObjectType, type Validator, type PropertyValidators } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { UserFacingError } from "./errors";
import { requireSessionActor } from "./userSessions";

type Actor = Awaited<ReturnType<typeof requireSessionActor>>;
type WithActor<Ctx> = Ctx & { readonly actor: Actor };

function sessionArgs<Args extends PropertyValidators>(args?: Args) {
  return v.object({ ...args, sessionToken: v.string() }) as unknown as Validator<ObjectType<Args> & { sessionToken: string }>;
}

function authenticate<Ctx extends QueryCtx, Args extends PropertyValidators, Result>(
  handler: (ctx: WithActor<Ctx>, args: ObjectType<Args>) => Result,
  actorField?: string,
) {
  return async (ctx: Ctx, input: ObjectType<Args> & { sessionToken: string }) => {
    const { sessionToken, ...args } = input;
    const actor = await requireSessionActor(ctx, sessionToken);
    // Existing endpoints name the actor differently. Never treat a target ID as
    // proof of identity, or pass a credential to document spreads or audit logs.
    const fields: Record<string, unknown> = input;
    if ((actorField && fields[actorField] !== actor.userId) ||
        (fields["currentUserId"] !== undefined && fields["currentUserId"] !== actor.userId)) {
      throw new UserFacingError("Unauthorized. The signed-in account does not match the requested actor.");
    }
    return handler({ ...ctx, actor }, args as unknown as ObjectType<Args>);
  };
}

export function protectedQuery<Args extends PropertyValidators = {}, Result = unknown>(definition: {
  args?: Args;
  handler: (ctx: WithActor<QueryCtx>, args: ObjectType<Args>) => Result;
}) {
  return query({
    args: sessionArgs(definition.args),
    handler: authenticate<QueryCtx, Args, Result>(definition.handler),
  });
}

export function protectedMutation<Key extends string>(actorField: Key) {
  return <Args extends PropertyValidators & Record<Key, PropertyValidators[string]>, Result>(definition: {
    args: Args;
    handler: (ctx: WithActor<MutationCtx>, args: ObjectType<Args>) => Result;
  }) => mutation({
    args: sessionArgs(definition.args),
    handler: authenticate<MutationCtx, Args, Result>(definition.handler, actorField),
  });
}

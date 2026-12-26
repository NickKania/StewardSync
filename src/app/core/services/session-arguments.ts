import { getFunctionName, type FunctionArgs, type FunctionReference } from 'convex/server';

type PublicFunction = FunctionReference<'query' | 'mutation' | 'action'>;

// The service supplies the session on ordinary calls. Login, revocation and
// explicit session checks can run before the current session has been installed.
export type ClientArgs<T extends PublicFunction> = FunctionArgs<T> extends { sessionToken: string }
  ? Omit<FunctionArgs<T>, 'sessionToken'> & { sessionToken?: string }
  : FunctionArgs<T>;

export function sessionArguments<T extends PublicFunction>(
  func: T, args: ClientArgs<T>, token: string | null
): FunctionArgs<T> {
  const name = getFunctionName(func);
  if (name.startsWith('testMode:') || name === 'auth:createDiscordSession' ||
      'sessionToken' in args) {
    return args as FunctionArgs<T>;
  }
  if (!token) throw new Error('Session expired. Please sign in again.');
  return { ...args, sessionToken: token } as FunctionArgs<T>;
}

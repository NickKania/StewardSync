import { assertInInjectionContext, DestroyRef, inject, Injectable, OnDestroy, signal } from '@angular/core';
import { ConvexClient } from 'convex/browser';
import { ConvexError } from 'convex/values';
import { FunctionReference, FunctionReturnType } from 'convex/server';
import { appRuntimeConfig } from '@core/config/runtime-config';
import { api } from '@convex/_generated/api';
import { environment } from '../../../environments/environment';
import { sessionArguments, type ClientArgs } from './session-arguments';
import { ConvexCustomLogger } from './convex-logger';

function normalizeConvexError(error: unknown): unknown {
  if (error instanceof ConvexError && typeof error.data === 'string') {
    error.message = error.data;
  }
  return error;
}

function rethrowWithApplicationMessage(error: unknown): never {
  throw normalizeConvexError(error);
}

@Injectable({
  providedIn: 'root'
})
export class ConvexService implements OnDestroy {
  private client: ConvexClient;
  private sessionToken: string | null = null;
  private readonly subscriptions = new Map<() => void, () => void>();

  setSessionToken(token: string | null): void {
    if (this.sessionToken === token) return;
    this.sessionToken = token;
    // A subscription captures credentials and data for a single identity.
    // New session views establish fresh subscriptions after this reset.
    for (const clear of this.subscriptions.keys()) clear();
  }

  /** Rebind live queries without resetting the page or discarding form state. */
  refreshSessionToken(token: string): void {
    if (this.sessionToken === token) return;
    this.sessionToken = token;
    for (const restart of [...this.subscriptions.values()]) restart();
  }

  constructor() {
    const convexUrl = appRuntimeConfig.convexUrl;

    if (!environment.production) {
      console.log('[ConvexService] initializing client', {
        convexUrl,
      });
    }
    this.client = new ConvexClient(convexUrl, {
      logger: new ConvexCustomLogger()
    });
  }

  get api(): typeof api {
    return api;
  }

  async query<T extends FunctionReference<'query'>>(
    func: T,
    args: ClientArgs<T>
  ): Promise<FunctionReturnType<T>> {
    return this.client.query(func, sessionArguments(func, args, this.sessionToken)).catch(rethrowWithApplicationMessage);
  }

  async mutation<T extends FunctionReference<'mutation'>>(
    func: T,
    args: ClientArgs<T>
  ): Promise<FunctionReturnType<T>> {
    return this.client.mutation(func, sessionArguments(func, args, this.sessionToken)).catch(rethrowWithApplicationMessage);
  }

  async action<T extends FunctionReference<'action'>>(
    func: T,
    args: ClientArgs<T>
  ): Promise<FunctionReturnType<T>> {
    return this.client.action(func, sessionArguments(func, args, this.sessionToken)).catch(rethrowWithApplicationMessage);
  }

  createReactiveQuery<T extends FunctionReference<'query'>>(
    func: T,
    args: ClientArgs<T>,
    onData?: (data: FunctionReturnType<T>) => void,
    destroyRef = this.getCurrentDestroyRef()
  ) {
    const data = signal<FunctionReturnType<T> | undefined>(undefined);
    const loading = signal(true);
    const error = signal<Error | null>(null);

    let active = true;
    let revision = 0;
    let stop: (() => void) | undefined;
    const subscribe = () => {
      if (!active) return;
      const current = ++revision;
      stop?.();
      const input = sessionArguments(func, args, this.sessionToken);
      stop = this.client.onUpdate(
        func,
        'sessionToken' in input ? { ...input, sessionToken: this.sessionToken } : input,
        (result) => {
          if (!active || current !== revision) return;
          data.set(result);
          loading.set(false);
          error.set(null);
          onData?.(result);
        },
        (queryError) => {
          if (!active || current !== revision) return;
          data.set(undefined);
          const normalized = normalizeConvexError(queryError);
          error.set(normalized instanceof Error ? normalized : new Error(String(normalized)));
          loading.set(false);
        }
      );
    };
    subscribe();

    const unsubscribe = () => {
      if (!active) return;
      active = false;
      this.subscriptions.delete(clear);
      stop?.();
    };
    const clear = () => {
      unsubscribe();
      data.set(undefined);
      error.set(null);
      loading.set(false);
    };
    this.subscriptions.set(clear, subscribe);
    const unregister = destroyRef?.onDestroy(unsubscribe);

    return {
      data: data.asReadonly(),
      loading: loading.asReadonly(),
      error: error.asReadonly(),
      unsubscribe: () => {
        if (!active) return;
        unregister?.();
        unsubscribe();
      }
    };
  }

  private getCurrentDestroyRef(): DestroyRef | undefined {
    try {
      assertInInjectionContext(this.createReactiveQuery);
    } catch {
      return undefined;
    }
    return inject(DestroyRef);
  }

  ngOnDestroy(): void {
    this.client.close();
  }
}

import "@angular/compiler";
import { DOCUMENT, PlatformLocation } from "@angular/common";
import { MockPlatformLocation, provideLocationMocks } from "@angular/common/testing";
import {
  Component, ErrorHandler, ɵIMAGE_CONFIG, InjectionToken, NgZone, RendererFactory2, createComponent, inject, runInInjectionContext,
  type ApplicationRef, type OnDestroy, type OnInit,
  ɵINJECTOR_SCOPE, ɵNoopNgZone, ɵinternalCreateApplication,
} from "@angular/core";
import { ActivatedRoute, Router, RouterOutlet, provideRouter, type Routes } from "@angular/router";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { appRuntimeConfig } from "@core/config/runtime-config";
import type { RoleName } from "@core/models";
import { AuthService, getUserStorageKey } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { DISCORD_SESSION_KEY, getDiscordSessionKey, storeDiscordSession } from "@core/utils/discord-session";
import { CallbackComponent } from "../../features/auth/callback/callback.component";
import { routes } from "../../app.routes";
import { resolveAuthorizedDestination } from "./route-access";
import { provideLocalTestMode } from "./test-mode.entry.local";
import { isLoopbackConvexUrl, TestModeService } from "./test-mode.service";
import type { TestModeLoginResult, TestModeResetResult } from "./test-mode.types";

const userStorageKey = () => getUserStorageKey(appRuntimeConfig.convexUrl);
const discordSessionKey = () => getDiscordSessionKey(appRuntimeConfig.convexUrl);
const originalUrl = appRuntimeConfig.convexUrl;
const originalStorage = ["localStorage", "sessionStorage"].map((key) => ({
  key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
}));
const applications: ApplicationRef[] = [];

function user(key: string, role: RoleName = "driver"): TestModeLoginResult["user"] {
  const roleId = `role-${role}` as Id<"roles">;
  return { _id: `user-${key}` as Id<"users">, name: key, roleId, createdAt: 1, role: {
    _id: roleId, name: role, displayName: role,
  } };
}

const manager = user("league_manager", "league_manager");
const driver = user("driver");
const secondDriver = user("driver_2");
const eventManager = user("event_manager", "event_manager");
const headSteward = user("head_steward", "head_steward");
const users = [manager, driver, secondDriver, eventManager, headSteward];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

interface Lifecycle {
  phase: "init" | "destroy";
  path: string;
  user: string | undefined;
}

const LIFECYCLE = new InjectionToken<Lifecycle[]>("route lifecycle");

@Component({
  selector: "app-route-probe",
  standalone: true,
  imports: [RouterOutlet],
  template: "<router-outlet />",
})
class RouteProbeComponent implements OnInit, OnDestroy {
  private readonly events = inject(LIFECYCLE);
  private readonly path = inject(ActivatedRoute).pathFromRoot
    .map(({ snapshot }) => snapshot.routeConfig?.path).filter(Boolean).join("/");
  private readonly user = inject(AuthService).user()?.name;

  ngOnInit(): void { this.events.push({ phase: "init", path: this.path, user: this.user }); }
  ngOnDestroy(): void { this.events.push({ phase: "destroy", path: this.path, user: this.user }); }
}

@Component({
  selector: "app-test-mode-router-host",
  standalone: true,
  imports: [RouterOutlet],
  template: `
    @if (auth.isAuthenticated()) {
      @for (key of [auth.sessionVersion()]; track key) { <router-outlet /> }
    } @else {
      <router-outlet />
    }
  `,
})
class TestModeRouterHostComponent {
  protected readonly auth = inject(AuthService);
}

function probeRoutes(config: Routes, canLeaveAdmin?: () => boolean | Promise<boolean>): Routes {
  return config.map((route) => {
    const { loadComponent, children, ...rest } = route;
    return {
      ...rest,
      ...(loadComponent ? { component: RouteProbeComponent } : {}),
      ...(children ? { children: probeRoutes(children, canLeaveAdmin) } : {}),
      ...(route.path === "users" && canLeaveAdmin ? { canDeactivate: [canLeaveAdmin] } : {}),
    };
  });
}

// Angular owns the router, directives, views and lifecycle. The renderer discards DOM writes.
const noop = () => undefined;
const renderer = {
  selectRootElement: (host: Element) => host,
  createElement: () => ({}), createComment: () => ({}), createText: () => ({}),
  appendChild: noop, insertBefore: noop, removeChild: noop, setValue: noop,
  setAttribute: noop, destroy: noop, parentNode: () => null, nextSibling: () => null,
};

async function setup(options?: {
  canLeaveAdmin?: () => boolean | Promise<boolean>;
  bootstrapBridge?: boolean;
}) {
  const events: Lifecycle[] = [];
  const action = mock(async () => ({
    sessionToken: "ss_sess_v2.verified", userId: manager._id, expiresAt: Date.now() + 900_000,
  }));
  const setSessionToken = mock((_value: string | null) => {});
  const refreshSessionToken = mock((_token: string) => {});
  const createReactiveQuery = mock(() => ({ unsubscribe: mock(() => {}) }));
  const query = mock(async (ref: FunctionReference<"query">, args: { sessionToken?: string }) => {
    if (getFunctionName(ref) === "auth:getSessionUser") {
      if (args.sessionToken === "ss_sess_v2.verified") return manager;
      return users.find(({ name }) => args.sessionToken === `test-mode-session:${name}`) ?? null;
    }
    return { enabled: true };
  });
  let resetResult: TestModeResetResult = {
    deletedByTable: {}, deletedUserIds: [], revokedUserIds: [], skippedUsers: [],
  };
  const mutation = mock(async (ref: FunctionReference<"mutation">, args: { roleOrKey?: string }) => {
    if (getFunctionName(ref) === "auth:revokeSession") return;
    if (getFunctionName(ref) === "testMode:reset") return resetResult;
    const identity = users.find(({ name }) => name === args.roleOrKey);
    if (!identity) throw new Error("Unknown test identity");
    return {
      user: identity,
      sessionToken: `test-mode-session:${identity.name}`,
      expiresInSeconds: 900,
      expiresAt: Date.now() + 900_000,
    };
  });
  const app = await ɵinternalCreateApplication({
    appProviders: [
      { provide: ɵINJECTOR_SCOPE, useValue: "root" },
      ErrorHandler,
      { provide: ɵIMAGE_CONFIG, useValue: { disableImageSizeWarning: true, disableImageLazyLoadWarning: true } },
      { provide: NgZone, useClass: ɵNoopNgZone },
      { provide: DOCUMENT, useValue: {} },
      { provide: PlatformLocation, useClass: MockPlatformLocation },
      ...provideLocationMocks(),
      provideRouter(probeRoutes(routes, options?.canLeaveAdmin)),
      { provide: RendererFactory2, useValue: { createRenderer: () => renderer } },
      { provide: ConvexService, useValue: { api, query, mutation, action, setSessionToken, refreshSessionToken, createReactiveQuery } },
      { provide: LIFECYCLE, useValue: events },
      ...(options?.bootstrapBridge ? provideLocalTestMode() : [TestModeService]),
    ],
  });
  applications.push(app);
  const auth = app.injector.get(AuthService);
  const router = app.injector.get(Router);
  const service = app.injector.get(TestModeService);
  const host = createComponent(TestModeRouterHostComponent, {
    environmentInjector: app.injector, hostElement: {} as Element,
  });
  app.attachView(host.hostView);
  app.tick();

  async function startAs(identity: TestModeLoginResult["user"], url: string) {
    await auth.whenInitialized();
    auth.setTestSession(identity, `test-mode-session:${identity.name}`, 900);
    app.tick();
    expect(await router.navigateByUrl(url)).toBe(true);
    app.tick();
  }

  return { app, auth, router, service, events, query, mutation, action, startAs, setSessionToken, refreshSessionToken, createReactiveQuery,
    setResetResult: (result: Partial<TestModeResetResult>) => { resetResult = { ...resetResult, ...result }; },
  };
}

function expectIdentity(auth: AuthService, identity: TestModeLoginResult["user"]): void {
  expect(auth.user()).toEqual(identity);
  expect(sessionStorage.getItem(userStorageKey())).toBe(identity._id);
  expect(auth.requireSessionToken()).toBe(`test-mode-session:${identity.name}`);
}

beforeEach(() => {
  Object.assign(appRuntimeConfig, { convexUrl: "http://127.0.0.1:3210" });
  for (const { key } of originalStorage) {
    const data = new Map<string, string>();
    Object.defineProperty(globalThis, key, { configurable: true, value: {
      get length() { return data.size; },
      key: (i: number) => [...data.keys()][i] ?? null,
      getItem: (name: string) => data.get(name) ?? null,
      setItem: (name: string, value: string) => { data.set(name, value); },
      removeItem: (name: string) => { data.delete(name); },
    } });
  }
});

afterEach(() => {
  for (const app of applications.splice(0).reverse()) app.destroy();
  Object.assign(appRuntimeConfig, { convexUrl: originalUrl });
  for (const { key, descriptor } of originalStorage) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

describe("local test mode backend access", () => {
  test("installs the automation bridge during local application initialization", async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const browserWindow: Pick<Window, "__STEWARDSYNC_TEST_MODE__"> = Object.assign(new EventTarget(), { __STEWARDSYNC_TEST_MODE__: undefined });
    Object.defineProperty(globalThis, "window", { configurable: true, value: browserWindow });
    try {
      const { auth } = await setup({ bootstrapBridge: true });
      const bridge = browserWindow.__STEWARDSYNC_TEST_MODE__;
      expect(bridge).toBeDefined();
      expect(await bridge?.getReadiness()).toBe("ready");
      await bridge?.loginAs("driver");
      expectIdentity(auth, driver);
    } finally {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  test("only accepts exact, port-qualified HTTP loopback endpoints", () => {
    for (const valid of ["http://127.0.0.1:3210", "http://localhost:3210/", "http://[::1]:3210"]) {
      expect(isLoopbackConvexUrl(valid)).toBe(true);
    }
    for (const invalid of [
      "https://localhost:3210", "http://127.0.0.2:3210", "http://localhost.evil:3210",
      "http://127.0.0.1", "http://localhost:65536", "http://localhost:3210/api",
      "http://localhost:3210?target=remote", "http://localhost:3210@remote.example", "http://localhost:3210\n",
    ]) {
      expect(isLoopbackConvexUrl(invalid)).toBe(false);
    }
  });

  test("rejects every remote operation before contacting Convex", async () => {
    const { service, query, mutation } = await setup();
    Object.assign(appRuntimeConfig, { convexUrl: "https://example.convex.cloud" });
    expect(await service.getReadiness()).toBe("non_loopback_target");
    for (const operation of [
      service.listTestUsers, service.ensureTestUsers, () => service.loginAs("driver"),
      () => service.stageScenario({ scenario: "baseline" }), () => service.stageCustom({}),
      service.getState, service.reset,
    ]) {
      await expect(operation()).rejects.toThrow("non_loopback_target");
    }
    expect(query).not.toHaveBeenCalled();
    expect(mutation).not.toHaveBeenCalled();
  });

  test("classifies readiness and resolves on a disconnected client's deadline", async () => {
    const { service, query } = await setup();
    expect(await service.getReadiness()).toBe("ready");
    query.mockRejectedValueOnce(new Error("Could not find public function for 'testMode:getStatus'"));
    expect(await service.getReadiness()).toBe("functions_missing");
    query.mockRejectedValueOnce(new Error("Test mode is disabled"));
    expect(await service.getReadiness()).toBe("disabled");
    query.mockResolvedValueOnce({ enabled: false });
    expect(await service.getReadiness()).toBe("disabled");
    query.mockImplementationOnce(() => new Promise(() => undefined));
    expect(await service.getReadiness(10)).toBe("unreachable");
  });
});

describe("verified StewardSync sessions", () => {
  test.each(["success", "wrong-state", "offline", "cross-tab"])(
    "validates the PKCE callback and keeps the session in memory (%s)", async mode => {
      const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
      const originalFetch = globalThis.fetch;
      const clientId = appRuntimeConfig.discordClientId;
      const origin = "https://app.example";
      let inClick = false;
      const popup = {
        closed: false,
        close: mock(() => {}),
        location: { replace(url: string) {
          const params = new URL(url).searchParams;
          expect(params.get("scope")).toBe("identify");
          expect(params.get("code_challenge_method")).toBe("S256");
          expect(params.get("redirect_uri")).toBe(origin + "/auth/callback");
          queueMicrotask(() => {
            const callback = (source: object, sender: string, state: string | null) =>
              browser.dispatchEvent(Object.assign(new Event("message"), {
                source, origin: sender, data: { type: "discord-auth-success", code: "code", state },
              }));
            callback({}, origin, "ignore-wrong-window");
            callback(popup, "https://other.example", "ignore-wrong-origin");
            callback(popup, origin, mode === "wrong-state" ? "invalid" : params.get("state"));
          });
        } },
      };
      const browser = Object.assign(new EventTarget(), {
        location: { origin },
        // Simulate a browser that loses user activation at the first await.
        open: () => inClick ? popup : null,
      });
      const exchange = mock(async () => Response.json({ access_token: "discord", expires_in: 300 }));
      const calls: string[] = [];
      let signedIn = false;
      try {
        globalThis.fetch = (async (url: string, init: RequestInit) => {
          if (url !== "/api/session") return exchange();
          const body = JSON.parse(String(init.body));
          calls.push(body.operation);
          if (body.operation === "logout") {
            if (mode === "offline") throw new Error("offline");
            signedIn = false;
            return new Response(null, { status: 204 });
          }
          if (body.operation === "login") {
            expect(body.discordAccessToken).toBe("discord");
            signedIn = true;
          }
          if (!signedIn) {
            expect(body.restore).toBe(true);
            return new Response(null, { status: 204 });
          }
          return Response.json({
            userId: manager._id, sessionToken: "ss_sess_v2.verified", sessionId: "device",
            expiresAt: Date.now() + 900_000, deviceExpiresAt: Date.now() + 86_400_000,
          });
        }) as unknown as typeof fetch;
        Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
        Object.assign(appRuntimeConfig, { convexUrl: "https://example.convex.cloud", discordClientId: "123" });
        const { auth, action, mutation, setSessionToken } = await setup();
        await auth.whenInitialized();
        inClick = true;
        const login = auth.loginWithDiscord();
        inClick = false;
        if (mode === "wrong-state") {
          await expect(login).rejects.toThrow("state mismatch");
          expect(exchange).not.toHaveBeenCalled();
          expect(action).not.toHaveBeenCalled();
          return;
        }
        await login;
        expect(calls).toEqual(["refresh", "login"]);
        expect(setSessionToken).toHaveBeenLastCalledWith("ss_sess_v2.verified");
        expect(auth.user()).toEqual(manager);
        expect(sessionStorage.length).toBe(0);
        expect(localStorage.length).toBe(0);
        if (mode === "cross-tab") {
          browser.dispatchEvent(Object.assign(new Event("storage"), {
            key: "steward_sync_sign_out", newValue: JSON.stringify({ userId: manager._id }),
          }));
        } else {
          if (mode === "success") {
            const reloaded = await setup();
            await reloaded.auth.whenInitialized();
            expect(reloaded.auth.user()).toEqual(manager);
            expect(exchange).toHaveBeenCalledTimes(1);
            expect(calls.at(-1)).toBe("refresh");
          }
          expect(await auth.logout()).toBe(mode === "success");
        }
        if (mode !== "cross-tab") expect(calls.at(-1)).toBe("logout");
        expect(mutation).not.toHaveBeenCalled();
        expect(auth.user()).toBeNull();
        expect(setSessionToken).toHaveBeenLastCalledWith(null);
        expect(localStorage.length).toBe(mode === "offline" ? 1 : 0);
        if (mode === "offline") {
          const reload = await setup();
          await reload.auth.whenInitialized();
          expect(reload.auth.user()).toBeNull();
          expect(calls.at(-1)).toBe("logout");
        }
      } finally {
        globalThis.fetch = originalFetch;
        Object.assign(appRuntimeConfig, { discordClientId: clientId });
        if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
        else Reflect.deleteProperty(globalThis, "window");
      }
    },
  );

  test.each(["success", "throws", "wrong-state", "expired", "denied", "storage-blocked"])(
    "continues in the same tab when popups are blocked (%s)", async mode => {
      const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
      const originalFetch = globalThis.fetch;
      const clientId = appRuntimeConfig.discordClientId;
      const origin = "https://app.example";
      const assign = mock((_url: string) => {});
      const browser = Object.assign(new EventTarget(), {
        location: { origin, pathname: "/login", assign },
        open() {
          if (mode === "throws") throw new DOMException("Blocked", "SecurityError");
          return null;
        },
        history: { replaceState: mock(() => {}) },
        opener: { postMessage: mock(() => {}) },
      });
      const exchange = mock(async (body: URLSearchParams) => {
        const bytes = new TextEncoder().encode(body.get("code_verifier")!);
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        const challenge = Buffer.from(digest).toString("base64url");
        expect(challenge).toBe(new URL(assign.mock.calls[0][0]).searchParams.get("code_challenge"));
        expect(body.get("code")).toBe("code");
        expect(sessionStorage.length).toBe(0);
        return Response.json({ access_token: "discord" });
      });
      try {
        Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
        Object.assign(appRuntimeConfig, { convexUrl: "https://example.convex.cloud", discordClientId: "123" });
        globalThis.fetch = (async (url: string, init: RequestInit) => {
          if (url !== "/api/session") return exchange(init.body as URLSearchParams);
          const body = JSON.parse(String(init.body));
          if (body.operation === "refresh") return new Response(null, { status: 401 });
          expect(body.discordAccessToken).toBe("discord");
          return Response.json({
            userId: manager._id, sessionToken: "ss_sess_v2.verified", sessionId: "device",
            expiresAt: Date.now() + 900_000, deviceExpiresAt: Date.now() + 86_400_000,
          });
        }) as unknown as typeof fetch;
        const { auth } = await setup();
        await auth.whenInitialized();
        if (mode === "storage-blocked") {
          sessionStorage.setItem = () => { throw new Error("blocked"); };
          await expect(auth.loginWithDiscord()).rejects.toThrow(/allow popups/i);
          expect(assign).not.toHaveBeenCalled();
          return;
        }
        await auth.loginWithDiscord();
        expect(assign).toHaveBeenCalledTimes(1);
        const url = new URL(assign.mock.calls[0][0]);
        expect(url.origin).toBe("https://discord.com");
        expect(url.searchParams.get("redirect_uri")).toBe(origin + "/auth/callback");
        expect(localStorage.length).toBe(0);
        expect(sessionStorage.length).toBe(1);
        const state = url.searchParams.get("state")!;
        if (mode === "expired") {
          const key = sessionStorage.key(0)!;
          const pending = JSON.parse(sessionStorage.getItem(key)!);
          sessionStorage.setItem(key, JSON.stringify({ ...pending, expiresAt: Date.now() - 1 }));
        }
        browser.location.pathname = "/auth/callback";
        const { auth: callback, app, router } = await setup();
        await callback.whenInitialized();
        if (mode === "success" || mode === "throws") {
          await router.navigateByUrl("/auth/callback?code=code&state=" + encodeURIComponent(state));
          const component = runInInjectionContext(app.injector, () => new CallbackComponent());
          await component.ngOnInit();
          expect(browser.history.replaceState).toHaveBeenCalledWith(undefined, "", "/auth/callback");
          expect(browser.opener.postMessage).not.toHaveBeenCalled();
          expect(callback.user()).toEqual(manager);
          expect(exchange).toHaveBeenCalledTimes(1);
        } else {
          await expect(callback.completeDiscordRedirect(mode === "denied" ? undefined : "code",
            mode === "wrong-state" ? "redirect.invalid" : state)).rejects.toThrow();
          expect(exchange).not.toHaveBeenCalled();
          expect(callback.user()).toBeNull();
        }
        expect(sessionStorage.length).toBe(0);
        expect(localStorage.length).toBe(0);
        await expect(callback.completeDiscordRedirect("code", state)).rejects.toThrow();
        expect(exchange).toHaveBeenCalledTimes(mode === "success" || mode === "throws" ? 1 : 0);
      } finally {
        globalThis.fetch = originalFetch;
        Object.assign(appRuntimeConfig, { discordClientId: clientId });
        if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
        else Reflect.deleteProperty(globalThis, "window");
      }
    },
  );

  test("a resumed tab renews in place and cannot adopt a different browser account", async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const originalFetch = globalThis.fetch;
    const browser = Object.assign(new EventTarget(), { location: { pathname: "/reports/my" } });
    let count = 0;
    try {
      Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
      globalThis.fetch = (async () => {
        count++;
        return Response.json({
          sessionId: count > 2 ? "another-device" : "device",
          sessionToken: count === 1 ? "ss_sess_v2.verified" : "ss_sess_v2.renewed",
          userId: count > 2 ? driver._id : manager._id,
          expiresAt: Date.now() + 120_000, deviceExpiresAt: Date.now() + 86_400_000,
        });
      }) as unknown as typeof fetch;
      const { auth, refreshSessionToken } = await setup();
      await auth.whenInitialized();
      const version = auth.sessionVersion();
      browser.dispatchEvent(new Event("focus"));
      await Bun.sleep(0);
      expect(refreshSessionToken).toHaveBeenCalledWith("ss_sess_v2.renewed");
      expect(auth.user()).toEqual(manager);
      expect(auth.sessionVersion()).toBe(version);
      browser.dispatchEvent(new Event("focus"));
      await Bun.sleep(0);
      expect(auth.user()).toBeNull();
      expect(refreshSessionToken).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  test.each(["http://127.0.0.1:3210", "https://example.convex.cloud"])(
    "purges legacy credentials without authenticating to %s", async convexUrl => {
      Object.assign(appRuntimeConfig, { convexUrl });
      const { auth, query, action, setSessionToken } = await setup();
      for (const storage of [localStorage, sessionStorage]) {
        storage.setItem("steward_sync_user", manager._id);
        storage.setItem(userStorageKey(), manager._id);
        storage.setItem(DISCORD_SESSION_KEY, JSON.stringify({ accessToken: "oauth-token" }));
        storage.setItem(discordSessionKey(), JSON.stringify({
          userId: manager._id, sessionToken: "ss_sess_old", expiresAt: Date.now() + 900_000,
        }));
        storage.setItem("steward_sync_discord_auth_result", JSON.stringify({ code: "old" }));
        storage.setItem("theme", "dark");
      }
      await auth.whenInitialized();
      expect(query).not.toHaveBeenCalled();
      expect(action).not.toHaveBeenCalled();
      expect(auth.user()).toBeNull();
      expect(setSessionToken).not.toHaveBeenCalledWith("ss_sess_old");
      for (const storage of [localStorage, sessionStorage]) {
        expect(storage.length).toBe(1);
        expect(storage.getItem("theme")).toBe("dark");
      }
    },
  );

  test.each(["expired", "revoked", "mismatched", "remote"])("rejects a %s fixture session without ID fallback", async state => {
    if (state === "remote") Object.assign(appRuntimeConfig, { convexUrl: "https://example.convex.cloud" });
    const { auth, query } = await setup();
    sessionStorage.setItem(userStorageKey(), driver._id);
    storeDiscordSession(sessionStorage, driver._id, "test-mode-session:driver", 900,
      state === "expired" ? 0 : Date.now(), discordSessionKey());
    if (state === "revoked") query.mockResolvedValueOnce(null);
    if (state === "mismatched") query.mockResolvedValueOnce(manager);
    await auth.whenInitialized();
    expect(auth.user()).toBeNull();
    expect(sessionStorage.getItem(discordSessionKey())).toBeNull();
    if (state === "remote" || state === "expired") expect(query).not.toHaveBeenCalled();
  });
});

describe("local test mode session lifecycle", () => {
  test("waits for persisted auth initialization before authenticating", async () => {
    const { service, query, mutation, auth } = await setup();
    sessionStorage.setItem(userStorageKey(), manager._id);
    storeDiscordSession(sessionStorage, manager._id, "test-mode-session:league_manager", 900,
      Date.now(), discordSessionKey());
    const restored = deferred<typeof manager>();
    const reading = deferred<void>();
    query.mockImplementationOnce(() => {
      reading.resolve(undefined);
      return restored.promise;
    });
    const switched = service.loginAs("driver");
    await reading.promise;
    expect(mutation).not.toHaveBeenCalled();
    restored.resolve(manager);
    expect((await switched).user).toEqual(driver);
    expectIdentity(auth, driver);
  });

  test("restores identity and uses the same tab credential after reload until it expires", async () => {
    const first = await setup();
    await first.service.loginAs("driver");
    applications.pop()?.destroy();

    const reload = await setup();
    await reload.auth.whenInitialized();
    expectIdentity(reload.auth, driver);
    expect(reload.query).toHaveBeenCalledWith(api.auth.getSessionUser, { sessionToken: "test-mode-session:driver" });
    expect(reload.setSessionToken).toHaveBeenCalledWith("test-mode-session:driver");
    expect(localStorage.getItem(discordSessionKey())).toBeNull();
  });

  test("clears the live identity when the server revokes the tab session", async () => {
    const { service, auth, createReactiveQuery, setSessionToken } = await setup();
    await service.loginAs("driver");
    const onData = createReactiveQuery.mock.calls.at(-1)?.[2] as unknown as (user: null) => void;
    onData(null);
    expect(auth.user()).toBeNull();
    expect(setSessionToken).toHaveBeenLastCalledWith(null);
    expect(sessionStorage.getItem(discordSessionKey())).toBeNull();
  });

  test.each(["deleted", "revoked"] as const)("clears the appropriate credentials for a %s user", async (state) => {
    const { service, auth, router, startAs, setResetResult } = await setup();
    await startAs(driver, "/driver-dashboard");
    setResetResult(state === "deleted" ? { deletedUserIds: [driver._id] } : { revokedUserIds: [driver._id] });
    await service.reset({ includeUsers: true });

    expect(sessionStorage.getItem(discordSessionKey())).toBeNull();
    expect(auth.getUserId()).toBe(null);
    expect(sessionStorage.getItem(userStorageKey())).toBe(null);
    expect(router.url).toBe("/login");
  });
});

describe("identity switches using the Angular router", () => {
  test.each([
    { redirectTo: "/admin/series" },
    { redirectTo: "/admin/users" },
    { navigate: false },
  ])("downgrades an admin session safely with %j", async (options) => {
    const { app, auth, router, service, startAs, events } = await setup();
    await startAs(manager, "/admin/users");
    const version = auth.sessionVersion();
    await service.loginAs("driver", options);
    app.tick();

    expect(router.url).toBe("/driver-dashboard");
    expect(auth.sessionVersion()).toBe(version);
    expectIdentity(auth, driver);
    expect(events.filter(({ phase }) => phase === "init")).toEqual([
      { phase: "init", path: "admin/users", user: "league_manager" },
      { phase: "init", path: "driver-dashboard", user: "driver" },
    ]);
  });

  test.each(["cancelled", "rejected"] as const)("rolls back a %s navigation", async (outcome) => {
    const { app, auth, router, service, startAs, events } = await setup({
      canLeaveAdmin: () => {
        if (outcome === "rejected") throw new Error("Navigation rejected");
        return false;
      },
    });
    await startAs(manager, "/admin/users");
    const priorSession = sessionStorage.getItem(discordSessionKey());
    const version = auth.sessionVersion();
    await expect(service.loginAs("driver", { redirectTo: "/admin/series" })).rejects.toThrow(outcome);
    app.tick();

    expect(router.url).toBe("/admin/users");
    expect(auth.sessionVersion()).toBe(version);
    expectIdentity(auth, manager);
    expect(sessionStorage.getItem(discordSessionKey())).toBe(priorSession);
    expect(events).toEqual([{ phase: "init", path: "admin/users", user: "league_manager" }]);
  });

  test("serializes overlapping switches through the earlier navigation rollback", async () => {
    const firstNavigation = deferred<boolean>();
    const navigating = deferred<void>();
    let blockFirst = true;
    const { app, auth, router, service, mutation, startAs } = await setup({
      canLeaveAdmin: () => {
        if (!blockFirst) return true;
        blockFirst = false;
        navigating.resolve(undefined);
        return firstNavigation.promise;
      },
    });
    await startAs(manager, "/admin/users");
    const firstResult = service.loginAs("driver").catch((error: unknown) => error);
    await navigating.promise;
    const second = service.loginAs("event_manager", { redirectTo: "/admin/series" });
    await Promise.resolve();
    expect(mutation).toHaveBeenCalledTimes(1);

    firstNavigation.resolve(false);
    expect(await firstResult).toEqual(new Error("Test mode sign-in navigation was cancelled"));
    await second;
    app.tick();
    expect(router.url).toBe("/admin/series");
    expectIdentity(auth, eventManager);
  });

  test("remounts the driver dashboard and tears down the old view on a same-route switch", async () => {
    const { app, auth, router, service, startAs, events } = await setup();
    await startAs(driver, "/driver-dashboard");
    const version = auth.sessionVersion();
    await service.loginAs("driver_2", { navigate: false });
    app.tick();

    expect(router.url).toBe("/driver-dashboard");
    expect(auth.sessionVersion()).toBe(version + 1);
    expectIdentity(auth, secondDriver);
    expect(events).toEqual([
      { phase: "init", path: "driver-dashboard", user: "driver" },
      { phase: "destroy", path: "driver-dashboard", user: "driver" },
      { phase: "init", path: "driver-dashboard", user: "driver_2" },
    ]);
  });

  test("remounts a reused parent when switching to an authorized sibling route", async () => {
    const { app, auth, router, service, startAs, events } = await setup();
    await startAs(manager, "/reviews/queue");
    const version = auth.sessionVersion();
    await service.loginAs("head_steward", { redirectTo: "/reviews/finalization" });
    app.tick();

    expect(router.url).toBe("/reviews/finalization");
    expect(auth.sessionVersion()).toBe(version + 1);
    expect(events.filter(({ path }) => path === "reviews")).toEqual([
      { phase: "init", path: "reviews", user: "league_manager" },
      { phase: "destroy", path: "reviews", user: "league_manager" },
      { phase: "init", path: "reviews", user: "head_steward" },
    ]);
  });

  test("reset waits for a pending switch before deciding which credentials to revoke", async () => {
    const navigation = deferred<boolean>();
    const navigating = deferred<void>();
    const { service, auth, router, startAs, mutation, setResetResult } = await setup({
      canLeaveAdmin: () => {
        navigating.resolve(undefined);
        return navigation.promise;
      },
    });
    await startAs(manager, "/admin/users");
    setResetResult({ revokedUserIds: [driver._id] });
    const switching = service.loginAs("driver");
    await navigating.promise;
    const resetting = service.reset({ includeUsers: true });
    await Promise.resolve();
    expect(mutation).toHaveBeenCalledTimes(1);

    navigation.resolve(true);
    await switching;
    await resetting;
    expect(router.url).toBe("/login");
    expect(auth.user()).toBeNull();
    expect(sessionStorage.getItem(userStorageKey())).toBeNull();
    expect(sessionStorage.getItem(discordSessionKey())).toBeNull();
  });

  test("resolves leaf fallbacks and preserves parameters and query strings on allowed routes", () => {
    expect(resolveAuthorizedDestination(routes, "/reviews/finalization", "steward")).toBe("/reviews/queue");
    expect(resolveAuthorizedDestination(routes, "/reports/example/edit", "driver")).toBe("/driver-dashboard");
    const url = "/reports/example/edit?source=test%2F#details";
    expect(resolveAuthorizedDestination(routes, url, "league_manager")).toBe(url);
    expect(resolveAuthorizedDestination(routes, "/admin", "league_manager")).toBe("/driver-dashboard");
    expect(resolveAuthorizedDestination(routes, "/race-reviews", "league_manager")).toBe("/driver-dashboard");
  });

  test.each([
    "",
    "   ",
    "reports/new",
    "https://evil.com/reports/new",
    "//evil.com",
    "//reports/new",
    "/reports/new//extra",
    "/reports\\new",
    "/reports/new(aux:x)",
    "/reports/new\n",
    "/driver-dashboard?=ignored#top",
    "/driver-dashboard?a=1&=bad",
    "/driver-dashboard?a=1&",
    "/driver-dashboard?",
  ])("rejects malformed redirectTo %j before authenticating", async (redirectTo) => {
    const { service, mutation } = await setup();
    await expect(service.loginAs("driver", { redirectTo })).rejects.toThrow("redirectTo");
    expect(mutation).not.toHaveBeenCalled();
  });

  test("preserves valid query strings (including + and %2B), fragments, and trailing slashes on redirectTo", async () => {
    const { service, router, auth } = await setup();
    await service.loginAs("driver", { redirectTo: "/driver-dashboard?name=Jane+Doe&expr=1%2B1#top" });
    expect(router.url).toBe("/driver-dashboard?name=Jane%20Doe&expr=1%2B1#top");
    expect(router.routerState.snapshot.root.queryParams).toEqual({ name: "Jane Doe", expr: "1+1" });
    expect(router.routerState.snapshot.root.fragment).toBe("top");
    expectIdentity(auth, driver);

    await service.loginAs("driver_2", { redirectTo: "/driver-dashboard/" });
    expect(router.url).toBe("/driver-dashboard");
    expectIdentity(auth, secondDriver);
  });

  test("aborts a pending loginAs and cancels any queued loginAs when logout happens", async () => {
    const authResponse = deferred<{ user: typeof driver; sessionToken: string; expiresInSeconds: number; expiresAt: number }>();
    const authenticating = deferred<void>();
    const { service, auth, mutation, startAs } = await setup();
    await startAs(manager, "/admin/users");
    mutation.mockImplementationOnce(() => {
      authenticating.resolve(undefined);
      return authResponse.promise;
    });

    const first = service.loginAs("driver");
    await authenticating.promise;
    const second = service.loginAs("driver_2");
    auth.logout();
    authResponse.resolve({ user: driver, sessionToken: "test-mode-session:driver", expiresInSeconds: 900, expiresAt: Date.now() + 900_000 });

    await expect(first).rejects.toThrow("superseded");
    await expect(second).rejects.toThrow("superseded");
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(auth.user()).toBeNull();
    expect(localStorage.getItem(userStorageKey())).toBeNull();
    expect(sessionStorage.getItem(discordSessionKey())).toBeNull();
  });

  test("does not restore an older session when logout occurs during a cancelled navigation", async () => {
    const navigation = deferred<boolean>();
    const navigating = deferred<void>();
    const { service, auth, startAs } = await setup({
      canLeaveAdmin: () => {
        navigating.resolve(undefined);
        return navigation.promise;
      },
    });
    await startAs(manager, "/admin/users");

    const pending = service.loginAs("driver");
    await navigating.promise;
    auth.logout();
    navigation.resolve(false);

    await expect(pending).rejects.toThrow("cancelled");
    expect(auth.user()).toBeNull();
    expect(localStorage.getItem(userStorageKey())).toBeNull();
    expect(sessionStorage.getItem(discordSessionKey())).toBeNull();
  });
});

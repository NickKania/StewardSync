import "@angular/compiler";
import { createEnvironmentInjector, Injector, signal, ɵEffectScheduler, ɵINJECTOR_SCOPE, type EnvironmentInjector } from "@angular/core";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import type { Id } from "@convex/_generated/dataModel";
import type { FetchedChannelBatch } from "@convex/lib/selfReportAnalysis";
import { AuthService } from "./auth.service";
import { SelfReportDiscordCacheService } from "./self-report-discord-cache.service";

const EVENT = "event" as Id<"events">;
const OTHER_EVENT = "other-event" as Id<"events">;
const STAFF = "staff" as Id<"users">;
const BATCH: FetchedChannelBatch = {
  startDate: 0,
  endDate: 100,
  truncated: false,
  messages: [10, 20, 50, 90].map((timestamp) => ({
    id: String(timestamp), content: "Channel message", authorId: "100001", authorUsername: "racer", url: "", timestamp,
  })),
};

describe("SelfReportDiscordCacheService", () => {
  let injector: EnvironmentInjector;
  let cache: SelfReportDiscordCacheService;
  const userId = signal<Id<"users"> | null>(STAFF);
  const role = signal("steward");
  const sessionVersion = signal(0);
  const flush = () => injector.get(ɵEffectScheduler).flush();

  beforeEach(() => {
    userId.set(STAFF);
    role.set("steward");
    sessionVersion.set(0);
    injector = createEnvironmentInjector([
      { provide: ɵINJECTOR_SCOPE, useValue: "root" },
      { provide: AuthService, useValue: { getUserId: userId, sessionVersion, hasRole: (...roles: string[]) => roles.includes(role()) } },
    ], Injector.NULL as EnvironmentInjector);
    cache = injector.get(SelfReportDiscordCacheService);
    flush();
  });

  afterEach(() => injector.destroy());

  it("returns a cached batch for its event, including empty fetches", () => {
    const emptyBatch = { ...BATCH, messages: [] };
    cache.store(cache.session(), EVENT, emptyBatch);
    expect(cache.get(EVENT, BATCH)).toEqual({ ...emptyBatch, fetchedAt: expect.any(Number) });
  });

  it("reuses a complete batch for a covered event and includes only the requested messages", () => {
    cache.store(cache.session(), EVENT, BATCH);
    const range = { startDate: 20, endDate: 90 };
    const reused = cache.get(OTHER_EVENT, range);
    expect(reused).toMatchObject({ ...range, truncated: false, fetchedAt: cache.get(EVENT, BATCH)?.fetchedAt });
    expect(reused?.messages.map(({ timestamp }) => timestamp)).toEqual([20, 50]);
    expect(cache.get(OTHER_EVENT, { startDate: 50, endDate: 120 })).toBeUndefined();
  });

  it("reuses a truncated batch only for the same event and window", () => {
    cache.store(cache.session(), EVENT, { ...BATCH, truncated: true });
    expect(cache.get(EVENT, BATCH)?.truncated).toBe(true);
    expect(cache.get(EVENT, { startDate: 0, endDate: 101 })).toBeUndefined();
    expect(cache.get(OTHER_EVENT, BATCH)).toBeUndefined();
    expect(cache.get(OTHER_EVENT, { startDate: 10, endDate: 90 })).toBeUndefined();
  });

  it("isolates another account immediately and drops responses from the old session", () => {
    const originalSession = cache.session();
    cache.store(originalSession, EVENT, BATCH);
    cache.store(originalSession, OTHER_EVENT, BATCH);
    userId.set("other-staff" as Id<"users">);
    expect(cache.get(EVENT, BATCH)).toBeUndefined();
    cache.store(originalSession, EVENT, BATCH);
    expect(cache.get(EVENT, BATCH)).toBeUndefined();
    userId.set(STAFF);
    expect(cache.get(OTHER_EVENT, BATCH)).toBeUndefined();
  });

  it("clears the entire cache on sign-out and role loss, even without a cache lookup", () => {
    cache.store(cache.session(), EVENT, BATCH);
    userId.set(null);
    flush();
    userId.set(STAFF);
    expect(cache.get(EVENT, BATCH)).toBeUndefined();

    cache.store(cache.session(), EVENT, BATCH);
    role.set("driver");
    flush();
    role.set("head_steward");
    expect(cache.get(EVENT, BATCH)).toBeUndefined();
  });

  it("evicts the least recently used batch at 20 entries", () => {
    const events = Array.from({ length: 21 }, (_, index) => ({
      id: `event-${index}` as Id<"events">,
      batch: { ...BATCH, startDate: index * 100, endDate: (index + 1) * 100, messages: [] },
    }));
    for (const { id, batch } of events.slice(0, 20)) cache.store(cache.session(), id, batch);
    expect(cache.get(events[0].id, events[0].batch)).toBeDefined();
    cache.store(cache.session(), events[20].id, events[20].batch);
    expect(cache.get(events[1].id, events[1].batch)).toBeUndefined();
    expect(cache.get(events[0].id, events[0].batch)).toBeDefined();
    expect(cache.get(events[20].id, events[20].batch)).toBeDefined();
  });
});

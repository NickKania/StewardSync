import { Injectable, computed, effect, inject } from "@angular/core";
import type { Id } from "@convex/_generated/dataModel";
import type { FetchedChannelBatch } from "@convex/lib/selfReportAnalysis";
import type { SelfReportDateRange } from "@convex/lib/selfReportWindow";
import { AuthService } from "./auth.service";

const STAFF_ROLES = ["steward", "head_steward", "event_manager", "league_manager"] as const;
const MAX_CACHED_EVENTS = 20;

export interface CachedDiscordBatch extends FetchedChannelBatch {
  fetchedAt: number;
}

interface StaffSession {
  userId: Id<"users">;
  version: number;
}

@Injectable({ providedIn: "root" })
export class SelfReportDiscordCacheService {
  private readonly auth = inject(AuthService);
  private readonly batches = new Map<Id<"events">, CachedDiscordBatch>();
  private owner: StaffSession | null = null;

  readonly session = computed<StaffSession | null>(() => {
    const userId = this.auth.getUserId();
    const version = this.auth.sessionVersion();
    return userId && this.auth.hasRole(...STAFF_ROLES) ? { userId, version } : null;
  }, { equal: (a, b) => a?.userId === b?.userId && a?.version === b?.version });

  constructor() {
    effect(() => this.syncSession());
  }

  get(eventId: Id<"events">, range: SelfReportDateRange): CachedDiscordBatch | undefined {
    if (!this.syncSession()) return;

    const sameEvent = this.batches.get(eventId);
    if (sameEvent?.startDate === range.startDate && sameEvent.endDate === range.endDate) {
      return this.touch(eventId, sameEvent);
    }

    // Partially overlapping ranges and truncated batches cannot cover another window.
    for (const [sourceEventId, batch] of [...this.batches].reverse()) {
      if (batch.truncated || batch.startDate > range.startDate || batch.endDate < range.endDate) continue;
      this.touch(sourceEventId, batch);
      return {
        ...batch,
        ...range,
        messages: batch.messages.filter(({ timestamp }) =>
          timestamp !== undefined && timestamp >= range.startDate && timestamp < range.endDate),
      };
    }
    return undefined;
  }

  store(session: StaffSession | null, eventId: Id<"events">, batch: FetchedChannelBatch): void {
    const current = this.syncSession();
    // A scan can finish after its initiating account has signed out or lost access.
    if (!current || session !== current) return;

    this.touch(eventId, { ...batch, fetchedAt: Date.now() });
    if (this.batches.size > MAX_CACHED_EVENTS) {
      const oldest = this.batches.keys().next();
      if (!oldest.done) this.batches.delete(oldest.value);
    }
  }

  private syncSession(): StaffSession | null {
    const session = this.session();
    if (this.owner !== session) {
      this.batches.clear();
      this.owner = session;
    }
    return session;
  }

  private touch(eventId: Id<"events">, batch: CachedDiscordBatch): CachedDiscordBatch {
    this.batches.delete(eventId);
    this.batches.set(eventId, batch);
    return batch;
  }
}

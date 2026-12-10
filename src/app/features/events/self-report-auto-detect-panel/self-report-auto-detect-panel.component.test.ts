import "@angular/compiler";
import { createEnvironmentInjector, Injector, runInInjectionContext, signal, ɵEffectScheduler, ɵINJECTOR_SCOPE, type EnvironmentInjector } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";

import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { SelfReportDiscordCacheService } from "@core/services/self-report-discord-cache.service";
import { ToastService } from "@core/services/toast.service";
import type { Id } from "@convex/_generated/dataModel";
import type { FetchedChannelBatch, LinkingResult, SelfReportLinkCandidate } from "@convex/lib/selfReportAnalysis";
import { parseSelfReportMessage } from "@convex/lib/selfReportParser";
import { SelfReportAutoDetectPanelComponent } from "./self-report-auto-detect-panel.component";

const EVENT_DATE = Date.UTC(2026, 4, 9);
const EVENT_ID = "event" as Id<"events">;
const RANGE = { startDate: EVENT_DATE - 1_000, endDate: EVENT_DATE + 1_000 };
const DISCORD_BATCH: FetchedChannelBatch = {
  ...RANGE,
  truncated: false,
  messages: [{
    id: "123", content: "Channel message", authorId: "100001", authorUsername: "racer",
    url: "https://discord.com/channels/1/2/123", timestamp: EVENT_DATE,
    mentions: [{ id: "100002", username: "other-racer" }],
  }],
};
const CONTENT = [
  "Your Name & Car Number: <@test-mode-driver_2>",
  "Name & Car Number of Other Driver: <@test-mode-driver>",
  "Race and Race Number: Brands Hatch Race 1",
  "Lap Number and Location: Lap 2 Turn 3",
  "Description of Incident: I locked the brakes.",
].join("\n");
const MATCH: LinkingResult = {
  totalMessages: 1, selfReportMessages: 1, matcherUsed: "deterministic",
  candidates: [], reportedUserChatHistories: [], truncated: false, skipped: [], linked: [],
};

let injector: EnvironmentInjector;

function createPanel(mode: "discord" | "paste" = "paste") {
  const userId = signal<Id<"users"> | null>("staff" as Id<"users">);
  const action = mock<(reference: string, args: unknown) => Promise<LinkingResult>>(async () => MATCH);
  const success = mock();
  injector = createEnvironmentInjector([
    { provide: ɵINJECTOR_SCOPE, useValue: "root" },
    {
      provide: AuthService,
      useValue: {
        getUserId: userId, sessionVersion: signal(0), hasRole: () => true, requireDiscordAccessToken: () => "fixture-token",
      },
    },
    { provide: ToastService, useValue: { success } },
    {
      provide: ConvexService,
      useValue: {
        api: { selfReportLinking: {
          analyzeSelfReportMessages: "analyze", linkSelfReportToReport: "link", unlinkSelfReport: "unlink",
          processSelfReportsForEvent: "process",
        } },
        action,
      },
    },
  ], Injector.NULL as EnvironmentInjector);
  const open = () => {
    const component = runInInjectionContext(injector, () => new SelfReportAutoDetectPanelComponent());
    const eventIdInput = component.eventId[SIGNAL];
    eventIdInput.applyValueToInputSignal(eventIdInput, EVENT_ID);
    const eventDateInput = component.eventDate[SIGNAL];
    eventDateInput.applyValueToInputSignal(eventDateInput, EVENT_DATE);
    const dateRangeInput = component.dateRange[SIGNAL];
    dateRangeInput.applyValueToInputSignal(dateRangeInput, RANGE);
    component.changeMode(mode);
    component.pastedText.set(`\n${CONTENT}\n`);
    injector.get(ɵEffectScheduler).flush();
    return component;
  };
  return { component: open(), open, action, success, cache: injector.get(SelfReportDiscordCacheService) };
}

describe("SelfReportAutoDetectPanelComponent", () => {
  afterEach(() => injector.destroy());

  it("requests and caches the fetched batch on the first Discord scan", async () => {
    const { component, action, cache } = createPanel("discord");
    action.mockResolvedValueOnce({ ...MATCH, fetchedChannelBatch: DISCORD_BATCH });
    await component.scan();
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith("process", {
      eventId: EVENT_ID, discordAccessToken: "fixture-token", includeMessages: true,
    });
    expect(cache.get(EVENT_ID, RANGE)).toMatchObject(DISCORD_BATCH);
    expect(component.result()).toEqual(MATCH);
    expect(component.cachedDiscordFetchedAt()).toBeNull();
  });

  it("analyzes the cached batch against current tickets on repeat scans and when revisiting", async () => {
    const { component, open, action, cache } = createPanel("discord");
    action.mockResolvedValueOnce({ ...MATCH, fetchedChannelBatch: DISCORD_BATCH });
    await component.scan();

    const analysisArgs = {
      eventId: EVENT_ID, discordAccessToken: "fixture-token", messages: DISCORD_BATCH.messages, truncated: false,
    };
    await component.scan();
    expect(action.mock.calls[1]).toEqual(["analyze", analysisArgs]);

    const currentMatch = { ...MATCH, linked: [{ messageId: "123", reportId: "report" as Id<"reports"> }] };
    action.mockResolvedValueOnce(currentMatch);
    const revisited = open();
    await Promise.resolve();
    expect(action.mock.calls[2]).toEqual(["analyze", analysisArgs]);
    expect(action).toHaveBeenCalledTimes(3);
    expect(revisited.result()).toEqual(currentMatch);
    expect(revisited.cachedDiscordFetchedAt()).toBe(cache.get(EVENT_ID, RANGE)?.fetchedAt ?? null);
  });

  it("refreshes directly from Discord and replaces the cached batch", async () => {
    const { component, action, cache } = createPanel("discord");
    const updatedBatch = { ...DISCORD_BATCH, messages: [] };
    action.mockResolvedValueOnce({ ...MATCH, fetchedChannelBatch: DISCORD_BATCH });
    await component.scan();
    await component.scan();
    action.mockResolvedValueOnce({ ...MATCH, fetchedChannelBatch: updatedBatch });
    await component.refreshFromDiscord();
    expect(action.mock.calls[2]).toEqual(["process", {
      eventId: EVENT_ID, discordAccessToken: "fixture-token", includeMessages: true,
    }]);
    expect(cache.get(EVENT_ID, RANGE)).toMatchObject(updatedBatch);
    expect(component.cachedDiscordFetchedAt()).toBeNull();
  });

  it("passes truncation through when re-analyzing a cached Discord batch", async () => {
    const { component, action } = createPanel("discord");
    const truncated = { ...MATCH, truncated: true };
    action
      .mockResolvedValueOnce({ ...truncated, fetchedChannelBatch: { ...DISCORD_BATCH, truncated: true } })
      .mockResolvedValueOnce(truncated);
    await component.scan();
    await component.scan();
    expect(action.mock.calls[1]).toEqual(["analyze", {
      eventId: EVENT_ID, discordAccessToken: "fixture-token", messages: DISCORD_BATCH.messages, truncated: true,
    }]);
    expect(component.result()?.truncated).toBe(true);
    expect(component.autoLinkCandidates()).toEqual([]);
  });

  it.each([
    ["https://discord.com.example/channels/1/2/3", "100001", "Enter a Discord message link"],
    ["", "test-mode-driver_2", "Enter a valid Discord author ID"],
    ["", "not an id", "Enter a valid Discord author ID"],
  ])("rejects a pasted input with URL %j and author %j", async (url, author, error) => {
    const { component, action } = createPanel();
    component.messageUrl.set(url);
    component.authorId.set(author);
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      await component.scan();
    } finally {
      log.mockRestore();
    }
    expect(action).not.toHaveBeenCalled();
    expect(component.error()).toBe(error);
    expect(component.busy()).toBeNull();
  });

  it("passes Local Test Mode identities and the event date to paste analysis", async () => {
    const { component, action } = createPanel();
    component.localTestMode.set(true);
    component.authorId.set(" test-mode-driver_2 ");
    await component.scan();
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith("analyze", {
      eventId: "event", discordAccessToken: "fixture-token",
      messages: [{
        id: expect.stringMatching(/^paste-[0-9a-f]{64}$/), authorId: "test-mode-driver_2",
        authorUsername: "", content: CONTENT, timestamp: EVENT_DATE, url: "",
      }],
    });
    expect(component.result()).toEqual(MATCH);
    expect(component.error()).toBe("");
    expect(component.busy()).toBeNull();

    component.updateMessageUrl("https://discord.com/channels/1/2/999");
    expect(component.result()).toBeNull();
  });

  it("hides bulk linking on truncated scans and applies link status to the selected candidate only", async () => {
    const { component, action, success } = createPanel();
    const candidate: SelfReportLinkCandidate = {
      candidateId: "candidate", messageId: "123", messageUrl: "", linked: false, warnings: [],
      parsed: parseSelfReportMessage(CONTENT, undefined, true).data!,
      raceMatch: null, reportingDriver: { name: "Test Driver 22" }, reportedDriver: { name: "Test Driver 11" },
      ticket: {
        reportId: "report" as Id<"reports">, expectedReportedDriverId: "driver" as Id<"drivers">,
        expectedEventId: "event" as Id<"events">, expectedRaceId: "race" as Id<"races">,
        ticketNumber: 12, raceNumber: 1, isFinalized: false,
      },
      match: {
        candidateId: "candidate", messageId: "123", matchedReportId: "report",
        confidence: 0.8, matchReason: "Matching details", autoLinkEligible: true, matcherUsed: "deterministic",
      },
    };
    const candidates = [
      candidate,
      { ...candidate, candidateId: "manual", match: { ...candidate.match!, autoLinkEligible: false } },
      { ...candidate, candidateId: "low-confidence", match: { ...candidate.match!, confidence: 0.79 } },
      { ...candidate, candidateId: "finalized", ticket: { ...candidate.ticket!, isFinalized: true } },
    ];
    component.result.set({ ...MATCH, truncated: true, candidates });
    expect(component.matchedCount()).toBe(1);
    expect(component.autoLinkCandidates()).toEqual([]);
    component.result.set({ ...MATCH, candidates });
    expect(component.autoLinkCandidates()).toEqual([candidate]);
    expect(component.hasSafeDiscordUrl("https://discord.com/channels/1/2/3")).toBe(true);
    expect(component.hasSafeDiscordUrl("javascript:alert(1)")).toBe(false);

    await component.link([candidates[0], candidates[3]]);
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith("link", expect.objectContaining({
      reportId: "report", expectedReportedDriverId: "driver", expectedEventId: "event", expectedRaceId: "race",
      candidateId: "candidate", snippet: "I locked the brakes.",
    }));
    expect(component.result()?.candidates.map(({ linked }) => linked)).toEqual([true, false, false, false]);
    expect(component.linkedCount()).toBe(1);
    expect(component.autoLinkCandidates()).toEqual([]);
    expect(success).toHaveBeenCalledWith("Linked 1 self-report");
  });
});

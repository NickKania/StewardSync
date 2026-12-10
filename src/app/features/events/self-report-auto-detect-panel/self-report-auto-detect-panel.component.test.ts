import "@angular/compiler";
import { Injector, runInInjectionContext } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { describe, expect, it, mock, spyOn } from "bun:test";

import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { ToastService } from "@core/services/toast.service";
import type { Id } from "@convex/_generated/dataModel";
import type { LinkingResult, SelfReportLinkCandidate } from "@convex/lib/selfReportAnalysis";
import { parseSelfReportMessage } from "@convex/lib/selfReportParser";
import { SelfReportAutoDetectPanelComponent } from "./self-report-auto-detect-panel.component";

const EVENT_DATE = Date.UTC(2026, 4, 9);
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

function createPanel() {
  const action = mock(async () => MATCH);
  const success = mock();
  const injector = Injector.create({
    providers: [
      { provide: AuthService, useValue: { requireDiscordAccessToken: () => "fixture-token" } },
      { provide: ToastService, useValue: { success } },
      {
        provide: ConvexService,
        useValue: {
          api: { selfReportLinking: {
            analyzeSelfReportMessages: "analyze", linkSelfReportToReport: "link", unlinkSelfReport: "unlink",
          } },
          action,
        },
      },
    ],
  });
  const component = runInInjectionContext(injector, () => new SelfReportAutoDetectPanelComponent());
  const eventIdInput = component.eventId[SIGNAL];
  eventIdInput.applyValueToInputSignal(eventIdInput, "event" as Id<"events">);
  const eventDateInput = component.eventDate[SIGNAL];
  eventDateInput.applyValueToInputSignal(eventDateInput, EVENT_DATE);
  component.changeMode("paste");
  component.pastedText.set(`\n${CONTENT}\n`);
  return { component, action, success };
}

describe("SelfReportAutoDetectPanelComponent", () => {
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
    ];
    component.result.set({ ...MATCH, truncated: true, candidates });
    expect(component.matchedCount()).toBe(1);
    expect(component.autoLinkCandidates()).toEqual([]);
    component.result.set({ ...MATCH, candidates });
    expect(component.autoLinkCandidates()).toEqual([candidate]);
    expect(component.hasSafeDiscordUrl("https://discord.com/channels/1/2/3")).toBe(true);
    expect(component.hasSafeDiscordUrl("javascript:alert(1)")).toBe(false);

    await component.link(component.autoLinkCandidates());
    expect(action).toHaveBeenCalledWith("link", expect.objectContaining({
      reportId: "report", expectedReportedDriverId: "driver", expectedEventId: "event", expectedRaceId: "race",
      candidateId: "candidate", snippet: "I locked the brakes.",
    }));
    expect(component.result()?.candidates.map(({ linked }) => linked)).toEqual([true, false, false]);
    expect(component.linkedCount()).toBe(1);
    expect(component.autoLinkCandidates()).toEqual([]);
    expect(success).toHaveBeenCalledWith("Linked 1 self-report");
  });
});

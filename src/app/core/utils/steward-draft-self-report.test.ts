import { describe, expect, it } from "bun:test";
import type { Id } from "@convex/_generated/dataModel";
import type { SelfReportLinkCandidate } from "@convex/lib/selfReportAnalysis";
import { parseSelfReportMessage } from "@convex/lib/selfReportParser";
import { matchDraftIncidentSelfReports, type StewardDraftIncident } from "./steward-draft-self-report";

function makeCandidate(overrides: {
  messageId?: string;
  candidateId?: string;
  reportingDriverId?: string;
  reportingName?: string;
  reportingNumber?: number;
  reportedDriverId?: string;
  reportedName?: string;
  reportedNumber?: number;
  raceId?: string | null;
  raceNumber?: number | null;
  lap?: string;
  turn?: string;
  description?: string;
  linked?: boolean;
} = {}): SelfReportLinkCandidate {
  const messageId = overrides.messageId ?? "msg-1";
  const parsed = parseSelfReportMessage([
    `Your Name & Car Number: ${overrides.reportingName ?? "Gaston Zamora"} #${overrides.reportingNumber ?? 66}`,
    `Name & Car Number of Other Driver: ${overrides.reportedName ?? "Carlos Tapia"} #${overrides.reportedNumber ?? 4}`,
    `Track & Race Number: Imola Race ${overrides.raceNumber ?? 1}`,
    `Lap Number & Location: Lap ${overrides.lap ?? "1"} Turn ${overrides.turn ?? "1"}`,
    `Description: ${overrides.description ?? "Ran wide and made contact in turn 1."}`,
  ].join("\n")).data!;

  return {
    candidateId: overrides.candidateId ?? `${messageId}:${"a".repeat(64)}`,
    messageId,
    messageUrl: `https://discord.com/channels/1/2/${messageId}`,
    parsed,
    displayDescription: parsed.description,
    raceMatch: {
      eventId: "event-1",
      raceId: overrides.raceId === undefined ? "race-1" : overrides.raceId,
      trackName: "Imola",
      raceNumber: overrides.raceNumber === undefined ? 1 : overrides.raceNumber,
      autoLinkEligible: overrides.raceId !== null,
      confidence: 1,
      matchType: "exact",
    },
    reportingDriver: {
      ...(overrides.reportingDriverId ? { driverId: overrides.reportingDriverId as Id<"drivers"> } : {}),
      name: overrides.reportingName ?? "Gaston Zamora",
      carNumber: overrides.reportingNumber ?? 66,
    },
    reportedDriver: {
      ...(overrides.reportedDriverId ? { driverId: overrides.reportedDriverId as Id<"drivers"> } : {}),
      name: overrides.reportedName ?? "Carlos Tapia",
      carNumber: overrides.reportedNumber ?? 4,
    },
    match: null,
    ticket: null,
    linked: overrides.linked ?? false,
    warnings: [],
  };
}

const DRAFT: StewardDraftIncident = {
  seriesId: "series-1",
  eventId: "event-1",
  trackName: "Imola",
  raceId: "race-1",
  raceNumber: 1,
  reportedDriverId: "zamora",
  reportedDriverName: "G. Zamora",
  reportedDriverNumber: 66,
  lap: "1",
  turn: "1",
  description: "Car 66 drives car 4 off the track through turn 1.",
};

describe("matchDraftIncidentSelfReports", () => {
  it("matches an unlinked event self-report against a draft steward incident and deduplicates multi-party messages", () => {
    const car4Slot = makeCandidate({
      messageId: "msg-1",
      candidateId: `msg-1:${"a".repeat(64)}`,
      reportingDriverId: "zamora",
      reportedDriverId: "tapia",
      reportedName: "Carlos Tapia",
      reportedNumber: 4,
    });
    const car12Slot = makeCandidate({
      messageId: "msg-1",
      candidateId: `msg-1:${"b".repeat(64)}`,
      reportingDriverId: "zamora",
      reportedDriverId: "other",
      reportedName: "Alex Smith",
      reportedNumber: 12,
    });
    const alreadyLinked = makeCandidate({
      messageId: "msg-2",
      reportingDriverId: "zamora",
      linked: true,
    });
    const wrongSession = makeCandidate({
      messageId: "msg-3",
      reportingDriverId: "zamora",
      raceId: "race-2",
      raceNumber: 2,
    });

    const matches = matchDraftIncidentSelfReports([car12Slot, car4Slot, alreadyLinked, wrongSession], DRAFT);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      candidate: { candidateId: car4Slot.candidateId },
      score: 1,
      autoLinkEligible: true,
    });
    expect(matches[0].reason).toContain("involved party in description (car #4)");
  });

  it("surfaces a driver match before session is selected without marking it auto-link eligible", () => {
    const candidate = makeCandidate({ reportingDriverId: "zamora" });
    const matches = matchDraftIncidentSelfReports([candidate], {
      ...DRAFT,
      raceId: "",
      raceNumber: null,
      lap: "",
      turn: "",
      description: "",
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].autoLinkEligible).toBe(false);
    expect(matches[0].score).toBeGreaterThanOrEqual(0.45);
  });
});

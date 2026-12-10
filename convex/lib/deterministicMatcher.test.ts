import { describe, expect, it } from "bun:test";
import type { AIReportInput, AISelfReportInput } from "./aiMatcher";
import { assignDeterministicMatches, matchSelfReportsDeterministic, scoreSelfReportPair, type ScoredPair } from "./deterministicMatcher";

const INCIDENT = {
  seriesId: "series", eventId: "event", raceId: "race-2", raceNumber: 2, trackName: "Brands Hatch",
  lap: "8", turn: "4", description: "Brakes locked approaching the hairpin.",
  reportingDriverName: null, reportingDriverNumber: null, reportedDriverName: null, reportedDriverNumber: null,
};
const SELF_REPORT: AISelfReportInput = {
  ...INCIDENT, messageId: "message", messageUrl: "",
  reportingDriverId: "at-fault", reportedDriverId: "affected",
};
const TICKET: AIReportInput = {
  ...INCIDENT, reportId: "ticket-1", status: "pending",
  reportingDriverId: "affected", reportedDriverId: "at-fault",
};

describe("deterministic self-report matching", () => {
  it("uses the Discord author as the ticket's at-fault driver and the other driver as confirmation", () => {
    const full = scoreSelfReportPair(SELF_REPORT, TICKET)!;
    const missingAffected = scoreSelfReportPair({ ...SELF_REPORT, reportedDriverId: undefined }, TICKET)!;
    expect(full).toMatchObject({ score: 1, autoLinkEligible: true });
    expect(full.reason).toContain("at-fault driver (driver ID)");
    expect(full.reason).toContain("affected driver (driver ID)");
    expect(missingAffected.score).toBeLessThan(full.score);
    expect(scoreSelfReportPair({
      ...SELF_REPORT, reportingDriverId: "affected", reportedDriverId: "at-fault",
    }, TICKET)).toBeNull();
    expect(matchSelfReportsDeterministic([{
      ...SELF_REPORT, reportingDriverId: undefined, reportedDriverId: TICKET.reportedDriverId,
    }], [TICKET])[0]).toMatchObject({ matchedReportId: null, autoLinkEligible: false });
  });

  it.each([
    [{ lap: "12" }, "conflicting laps"],
    [{ turn: "10" }, "conflicting turns"],
  ])("holds a matching driver and session with contradictory details %j", (changed, reason) => {
    const [match] = matchSelfReportsDeterministic([SELF_REPORT], [{ ...TICKET, ...changed }]);
    expect(match).toMatchObject({ matchedReportId: null, suggestedReportId: TICKET.reportId, autoLinkEligible: false });
    expect(match.matchReason).toContain(reason);
  });

  it.each([
    ["7", "8", "4", "4", "lap differs by one"],
    ["9", "8", "4", "4", "lap differs by one"],
    ["8", "8", "Turn 0", "Turn 1", "adjacent turn"],
    ["8", "8", "T5/6", "6", "same turn"],
    ["last", "final lap", "4", "4", "same lap"],
  ])("corroborates lap %s vs %s and turn %s vs %s", (lap, reportLap, turn, reportTurn, reason) => {
    const pair = scoreSelfReportPair(
      { ...SELF_REPORT, lap, turn, description: "My fault." },
      { ...TICKET, lap: reportLap, turn: reportTurn },
    );
    expect(pair?.autoLinkEligible).toBe(true);
    expect(pair?.reason).toContain(reason);
  });

  it("uses incident details with a staff-filed ticket and rejects tickets already linked", () => {
    const staffFiled = { ...TICKET, isStewardReported: true, reportingDriverId: "steward" };
    expect(scoreSelfReportPair(SELF_REPORT, staffFiled)).toMatchObject({
      autoLinkEligible: true, reason: expect.stringContaining("staff-filed ticket"),
    });
    expect(scoreSelfReportPair(SELF_REPORT, { ...staffFiled, isStewardReported: false })).toBeNull();
    expect(scoreSelfReportPair(SELF_REPORT, { ...staffFiled, alreadyLinked: true })).toBeNull();
    expect(matchSelfReportsDeterministic([SELF_REPORT], [{ ...TICKET, alreadyLinked: true }])[0]).toMatchObject({
      matchedReportId: null, autoLinkEligible: false,
    });
  });

  it("matches involved-party car numbers and names mentioned in staff-filed ticket descriptions", () => {
    const selfReport: AISelfReportInput = {
      ...SELF_REPORT,
      raceNumber: 1,
      lap: "1",
      turn: "1",
      reportingDriverNumber: 66,
      reportingDriverName: "Gaston Zamora",
      reportedDriverNumber: 4,
      reportedDriverName: "Carlos Tapia",
      description: "Tried to slot in behind the BMW and hit your front bumper.",
    };
    const matchingStaffTicket: AIReportInput = {
      ...TICKET,
      reportId: "ticket-car-4",
      raceNumber: 1,
      lap: "1",
      turn: "1",
      isStewardReported: true,
      reportingDriverId: null,
      reportedDriverNumber: 66,
      reportedDriverName: "G. Zamora",
      description: "Car 66 drives car 4 off the track through turn 1 causing a loss of 2 positions.",
    };
    const otherStaffTicket: AIReportInput = {
      ...matchingStaffTicket,
      reportId: "ticket-car-40",
      description: "Car 66 squeezes car 40 wide through turn 1.",
    };

    const withMention = scoreSelfReportPair(selfReport, matchingStaffTicket)!;
    const withoutMention = scoreSelfReportPair(selfReport, otherStaffTicket)!;
    expect(withMention.score).toBe(1);
    expect(withMention.reason).toContain("involved party in description (car #4)");
    expect(withoutMention.score).toBe(0.9);
    expect(withoutMention.reason).not.toContain("car #4");

    const [assigned] = matchSelfReportsDeterministic([selfReport], [otherStaffTicket, matchingStaffTicket]);
    expect(assigned).toMatchObject({
      matchedReportId: "ticket-car-4",
      confidence: 1,
      autoLinkEligible: true,
    });
  });

  it("assigns separate tickets for the affected drivers named in one self-report", () => {
    const second = { ...TICKET, reportId: "ticket-2", reportingDriverId: "second-affected" };
    const matches = matchSelfReportsDeterministic([{
      ...SELF_REPORT, reportedDriverIds: ["affected", "second-affected"],
    }], [second, TICKET]);
    expect(matches).toMatchObject([
      { candidateId: "message:0", messageId: "message", matchedReportId: TICKET.reportId, autoLinkEligible: true, matcherUsed: "deterministic" },
      { candidateId: "message:1", messageId: "message", matchedReportId: second.reportId, autoLinkEligible: true, matcherUsed: "deterministic" },
    ]);
  });

  it("assigns both candidates when the best single edge would leave the second candidate unassigned", () => {
    const first = { ...SELF_REPORT, candidateId: "first" };
    const second = { ...SELF_REPORT, candidateId: "second" };
    const pair = (selfReport: AISelfReportInput, reportId: string, score: number): ScoredPair => ({
      selfReport, report: { ...TICKET, reportId }, score, reason: "matching evidence", autoLinkEligible: true,
    });
    const matches = assignDeterministicMatches([first, second], new Map([
      [first.candidateId, [pair(first, "ticket-1", 1), pair(first, "ticket-2", 0.9)]],
      [second.candidateId, [pair(second, "ticket-1", 0.94)]],
    ]));
    expect(matches).toMatchObject([
      { matchedReportId: "ticket-2", autoLinkEligible: true },
      { matchedReportId: "ticket-1", autoLinkEligible: true },
    ]);
  });

  it("holds equally plausible tickets and candidates rather than guessing from input order", () => {
    const second = { ...TICKET, reportId: "ticket-2", turn: "5" };
    const [closeTickets] = matchSelfReportsDeterministic([SELF_REPORT], [second, TICKET]);
    expect(closeTickets).toMatchObject({ autoLinkEligible: false, matchedReportId: null });
    expect(closeTickets.matchReason).toContain("Competing assignments");
    const closeCandidates = matchSelfReportsDeterministic([SELF_REPORT, {
      ...SELF_REPORT, messageId: "second-message", lap: "9",
    }], [TICKET]);
    expect(closeCandidates).toHaveLength(2);
    for (const match of closeCandidates) {
      expect(match).toMatchObject({ matchedReportId: null, autoLinkEligible: false });
      expect(match.matchReason).toContain("Competing assignments");
    }
  });
});

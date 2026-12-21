import { expect, it, spyOn } from "bun:test";
import type { Doc, Id } from "../_generated/dataModel";
import { matchSelfReportsWithAI, type AIReportInput, type AISelfReportInput } from "./aiMatcher";
import { assignDeterministicMatches, scoreSelfReportPair, type ScoredPair } from "./deterministicMatcher";
import { matchRace } from "./raceMatcher";
import { analyzeMessages, type EventMatchContext, type EventReport } from "./selfReportAnalysis";
import { parseSelfReportMessage } from "./selfReportParser";

const eventTime = Date.UTC(2026, 4, 9);
const event = {
  _id: "event", seriesId: "series", eventNumber: 3, eventDate: eventTime, trackName: "Spa",
  races: [{ _id: "race", raceNumber: 2 }],
};
const shared = {
  eventId: "event", seriesId: "series", raceId: "race", raceNumber: 2, trackName: "Spa",
  lap: "3", turn: "4", description: "Locked the brakes on the approach",
  reportingDriverName: null, reportingDriverNumber: null,
  reportedDriverName: null, reportedDriverNumber: null,
};
const input: AISelfReportInput = {
  ...shared, candidateId: "slot-a", messageId: "123", messageUrl: "",
  reportingDriverId: "at-fault", reportedDriverId: "affected",
};
const report: AIReportInput = {
  ...shared, reportId: "ticket-a", reportingDriverId: "affected", reportedDriverId: "at-fault", status: "pending",
};

it("holds incident conflicts and requires at least one corroborating detail", () => {
  const differentLap = scoreSelfReportPair(input, { ...report, lap: "8" })!;
  expect(differentLap.autoLinkEligible).toBe(false);
  expect(differentLap.reason).toContain("conflicting laps");
  expect(differentLap.score).toBeLessThan(scoreSelfReportPair(input, report)!.score);

  const differentTurn = scoreSelfReportPair(input, { ...report, turn: "9" })!;
  expect(differentTurn.autoLinkEligible).toBe(false);
  expect(differentTurn.reason).toContain("conflicting turns");
  expect(scoreSelfReportPair({ ...input, lap: "", turn: "", description: "Car contact" }, {
    ...report, description: "Car contact",
  })?.autoLinkEligible).toBe(false);
  expect(scoreSelfReportPair({ ...input, lap: "", turn: "" }, report)?.autoLinkEligible).toBe(true);
  expect(scoreSelfReportPair(input, report)?.autoLinkEligible).toBe(true);
});

function assignMatrix(weights: number[][]) {
  const candidates = weights.map((_, index) => ({ ...input, candidateId: `slot-${index}` }));
  const tickets = weights[0].map((_, index) => ({ ...report, reportId: `ticket-${index}` }));
  const pairs = new Map(candidates.map((selfReport, row) => [
    selfReport.candidateId,
    weights[row].map((score, column): ScoredPair => ({
      selfReport, report: tickets[column], score, reason: "matching evidence", autoLinkEligible: true,
    })),
  ]));
  return assignDeterministicMatches(candidates, pairs);
}

it("finds the global optimum when a greedy highest-score link would lose weight", () => {
  const matches = assignMatrix([[0.99, 0.92], [0.91, 0.71]]);
  expect(matches.map((match) => match.matchedReportId)).toEqual(["ticket-1", "ticket-0"]);
  expect(matches.every((match) => match.autoLinkEligible)).toBe(true);
});

it("holds near-optimal swaps and competing candidates within 0.05 for a ticket", () => {
  const swap = assignMatrix([[0.99, 0.93], [0.86, 0.78]]);
  const competition = assignMatrix([[0.90], [0.85]]);
  const unrelated = assignMatrix([[0.90, 0], [0.85, 0], [0, 0.90]]);
  expect([...swap, ...competition].every((match) =>
    !match.autoLinkEligible && match.matchReason.includes("Competing assignments"),
  )).toBe(true);
  expect([...swap, ...competition].every((match) => match.matchedReportId === null)).toBe(true);
  expect(unrelated[2].autoLinkEligible).toBe(true);
});

it("keeps AI suggestions manual when the at-fault identity is missing", async () => {
  const previousJevKey = process.env["JEV_API_KEY"];
  const previousTypesafeKey = process.env["TYPESAFE_API_KEY"];
  const previousMode = process.env["STEWARDSYNC_TEST_MODE"];
  process.env["JEV_API_KEY"] = "test";
  delete process.env["TYPESAFE_API_KEY"];
  process.env["STEWARDSYNC_TEST_MODE"] = "false";
  const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    model: "jev-1.14.0",
    answers: {
      matched_ticket: {
        type: "choice",
        choice: "ticket_0",
        confidence: 0.95,
        probabilities: { ticket_0: 0.97, no_match: 0.03 },
      },
    },
  }));
  try {
    const [result] = await matchSelfReportsWithAI(
      [{ ...input, reportingDriverId: undefined }],
      [{ ...report, isStewardReported: true }],
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.matcherUsed).toBe("ai");
    expect(result.autoLinkEligible).toBe(false);
    expect(result.matchedReportId).toBeNull();
    expect(result.suggestedReportId).toBe(report.reportId);
    expect(result.matchReason).toContain("at-fault identity requires confirmation");
  } finally {
    fetchMock.mockRestore();
    if (previousJevKey === undefined) delete process.env["JEV_API_KEY"];
    else process.env["JEV_API_KEY"] = previousJevKey;
    if (previousTypesafeKey === undefined) delete process.env["TYPESAFE_API_KEY"];
    else process.env["TYPESAFE_API_KEY"] = previousTypesafeKey;
    if (previousMode === undefined) delete process.env["STEWARDSYNC_TEST_MODE"];
    else process.env["STEWARDSYNC_TEST_MODE"] = previousMode;
  }
});

it("resolves repeated tracks by timestamp before considering race numbers", () => {
  const later = { ...event, _id: "later", eventDate: eventTime + 14 * 86400000, eventNumber: 5 };
  const result = matchRace("Spa", 2, [later, event], { timestamp: eventTime, targetEventId: later._id });
  expect(result?.eventId).toBe(event._id);
  expect(result?.autoLinkEligible).toBe(false);
  expect(matchRace("Spa", 2, [later, event], { targetEventId: later._id })?.autoLinkEligible).toBe(false);
  const wrongRace = matchRace("Spa", 1, [{ ...later, races: [{ _id: "other-race", raceNumber: 1 }] }, event], {
    timestamp: eventTime, targetEventId: event._id,
  });
  expect(wrongRace?.eventId).toBe(event._id);
  expect(wrongRace?.raceId).toBeNull();
  expect(matchRace("Spa", 2, [event], { roundNumber: 4 })).toBeNull();
  expect(matchRace("Spa", null, [event])?.raceNumber).toBe(2);
  expect(matchRace("Spa", null, [{ ...event, races: [...event.races, { _id: "race-1", raceNumber: 1 }] }]))
    .toMatchObject({ raceId: null, raceNumber: null, autoLinkEligible: false });
});

function incident(otherDrivers: string, raceInfo = "Spa", description = shared.description) {
  return [
    "Your Name & Car Number: Alex 34",
    `Name & Car Number of Other Drivers: ${otherDrivers}`,
    `Race and Race Number: ${raceInfo}`,
    "Lap Number and Location: Lap 3 Turn 4",
    `Description of Incident: ${description}`,
  ].join("\n");
}

it("parses handles, car numbers, missing races, and gated fixture mentions", () => {
  const content = incident("@racer, Pat #12, #56 Chris, <@!test-mode-driver_2>");
  const parsed = parseSelfReportMessage(content, "test-mode-driver", true).data!;
  expect(parsed.reportingDriverName).toBe("Alex");
  expect(parsed.reportingCarNumber).toBe(34);
  expect(parsed.raceInfo.raceNumber).toBeNull();
  expect(parsed.otherDrivers).toEqual([
    { username: "racer" }, { name: "Pat", carNumber: 12 }, { name: "Chris", carNumber: 56 },
    { discordId: "test-mode-driver_2" },
  ]);
  expect(parseSelfReportMessage(content).data?.reportedDiscordIds).toEqual([]);
});

it("keeps links attached to the same incident and driver after a reorder and flags edits", async () => {
  const otherDriver = "other-driver";
  const secondReport = {
    ...report, reportId: "ticket-b", reportingDriverId: otherDriver,
  };
  const reports = [report, secondReport].map((entry, index): EventReport => ({
    ...entry, reportId: entry.reportId as Id<"reports">, ticketNumber: index + 1, isFinalized: false,
    expectedReportedDriverId: entry.reportedDriverId as Id<"drivers">,
    expectedEventId: "event" as Id<"events">, expectedRaceId: "race" as Id<"races">,
  }));
  const context: EventMatchContext = {
    event, events: [event], startDate: eventTime - 3600000, endDate: eventTime + 86400000,
    drivers: [
      { _id: "at-fault", driverNumber: 34, driverName: "Alex" },
      { _id: "affected", driverName: "Bob", userId: "bob-user" },
      { _id: otherDriver, driverName: "Pat", driverNumber: 12 },
    ] as Doc<"drivers">[],
    users: [{ _id: "bob-user", discordUsername: "racer" }] as Doc<"users">[],
    reports,
  };
  const message = (content: string) => ({ id: "123", authorId: "", authorUsername: "", content, url: "", timestamp: eventTime });
  const initial = await analyzeMessages([message(incident("@racer, Pat #12"))], context, false);
  const linked = initial.candidates.find((candidate) => candidate.reportedDriver.driverId === "affected")!;
  expect(linked.match?.autoLinkEligible).toBe(true);
  expect(linked.ticket?.reportId).toBe("ticket-a");

  reports[0] = { ...reports[0], selfReportMessageId: "123", selfReportCandidateId: linked.candidateId, alreadyLinked: true };
  const reordered = await analyzeMessages([message(incident("Pat #12, @racer"))], context, false);
  expect(reordered.candidates.find((candidate) => candidate.linked)).toMatchObject({
    candidateId: linked.candidateId,
    reportedDriver: { driverId: "affected" },
    ticket: { reportId: "ticket-a" },
  });
  expect(reordered.candidates.find((candidate) => candidate.reportedDriver.driverId === otherDriver)).toMatchObject({
    linked: false, ticket: { reportId: "ticket-b" },
  });
  expect(reordered.skipped).toEqual([]);

  const changed = await analyzeMessages([message(incident("Pat #12, @racer", "Spa", "Changed incident details"))], context, false);
  expect(changed.candidates).toHaveLength(2);
  for (const candidate of changed.candidates) {
    expect(candidate).toMatchObject({ linked: false, match: null, ticket: null });
    expect(candidate.warnings).toContain("An existing link for this message needs staff reconciliation");
  }
  expect(changed.skipped[0].reason).toContain("message linked to ticket #1 changed");
});

it("clears the suggestion and returns the reported user's in-window chat history on a confident Jev no_match", async () => {
  const previousJevKey = process.env["JEV_API_KEY"];
  const previousTypesafeKey = process.env["TYPESAFE_API_KEY"];
  const previousMode = process.env["STEWARDSYNC_TEST_MODE"];
  process.env["JEV_API_KEY"] = "test";
  delete process.env["TYPESAFE_API_KEY"];
  process.env["STEWARDSYNC_TEST_MODE"] = "false";
  const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    model: "jev-1.14.0",
    answers: {
      matched_ticket: {
        type: "choice",
        choice: "no_match",
        confidence: 0.99,
        probabilities: { ticket_0: 0.01, no_match: 0.99 },
      },
    },
  }));
  const ticketReport: EventReport = {
    ...report,
    reportId: "ticket-a" as Id<"reports">,
    ticketNumber: 7,
    isFinalized: false,
    reportedDriverName: "Alex",
    reportedDriverNumber: 34,
    reportedDiscordId: "222222222222222222",
    reportedUsername: "alex34",
    expectedReportedDriverId: "at-fault" as Id<"drivers">,
    expectedEventId: "event" as Id<"events">,
    expectedRaceId: "race" as Id<"races">,
  };
  const context: EventMatchContext = {
    event,
    events: [event],
    startDate: eventTime - 3600000,
    endDate: eventTime + 86400000,
    drivers: [
      { _id: "at-fault", driverNumber: 34, driverName: "Alex", username: "alex34", userId: "alex-user" },
      { _id: "affected", driverName: "Bob", userId: "bob-user" },
    ] as Doc<"drivers">[],
    users: [
      { _id: "alex-user", discordId: "222222222222222222", discordUsername: "alex34" },
      { _id: "bob-user", discordId: "111111111111111111", discordUsername: "racer" },
    ] as Doc<"users">[],
    reports: [ticketReport],
  };
  const selfReportText = [
    "Your Name & Car Number: <@222222222222222222>",
    "Name & Car Number of Other Driver: <@111111111111111111>",
    "Race and Race Number: Spa Race 2",
    "Lap Number and Location: unknown",
    "Description of Incident: Unrelated pit exit scrape.",
  ].join("\n");
  const messages = [
    {
      id: "100",
      authorId: "222222222222222222",
      authorUsername: "alex34",
      authorDisplayName: "Alex #34",
      content: "Too old message outside event window",
      timestamp: eventTime - 7200000,
      url: "https://discord.com/channels/1/2/100",
    },
    {
      id: "200",
      authorId: "222222222222222222",
      authorUsername: "alex34",
      authorDisplayName: "Alex #34",
      content: "Sorry everyone, rough race 2 for me.",
      timestamp: eventTime + 1000,
      url: "https://discord.com/channels/1/2/200",
    },
    {
      id: "201",
      authorId: "999999999999999999",
      authorUsername: "bystander",
      content: "Good race all!",
      timestamp: eventTime + 2000,
      url: "https://discord.com/channels/1/2/201",
    },
    {
      id: "202",
      authorId: "222222222222222222",
      authorUsername: "alex34",
      authorDisplayName: "Alex #34",
      content: selfReportText,
      timestamp: eventTime + 3000,
      url: "https://discord.com/channels/1/2/202",
    },
  ];
  try {
    const analysis = await analyzeMessages(messages, context, true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(analysis.matcherUsed).toBe("ai");
    expect(analysis.candidates).toHaveLength(1);
    const [candidate] = analysis.candidates;
    expect(candidate.ticket).toBeNull();
    expect(candidate.match).toMatchObject({
      matchedReportId: null,
      autoLinkEligible: false,
      noMatchConfirmed: true,
      matcherUsed: "ai",
      confidence: 0,
    });
    expect(candidate.match?.suggestedReportId).toBeUndefined();
    expect(candidate.reportedUserChatHistory?.map((entry) => entry.messageId)).toEqual(["200", "202"]);
    expect(analysis.reportedUserChatHistories).toEqual([
      {
        reportId: "ticket-a" as Id<"reports">,
        ticketNumber: 7,
        reportedDriverName: "Alex",
        reportedDriverNumber: 34,
        messages: [
          expect.objectContaining({ messageId: "200", authorName: "Alex #34", content: "Sorry everyone, rough race 2 for me." }),
          expect.objectContaining({ messageId: "202", authorName: "Alex #34" }),
        ],
      },
    ]);
  } finally {
    fetchMock.mockRestore();
    if (previousJevKey === undefined) delete process.env["JEV_API_KEY"];
    else process.env["JEV_API_KEY"] = previousJevKey;
    if (previousTypesafeKey === undefined) delete process.env["TYPESAFE_API_KEY"];
    else process.env["TYPESAFE_API_KEY"] = previousTypesafeKey;
    if (previousMode === undefined) delete process.env["STEWARDSYNC_TEST_MODE"];
    else process.env["STEWARDSYNC_TEST_MODE"] = previousMode;
  }
});

it("excludes self-reports for other events or other active series from the event candidate list", async () => {
  const context: EventMatchContext = {
    event,
    seriesName: "GT3 Sprint",
    otherSeriesNames: ["Git Gud"],
    events: [
      event,
      { ...event, _id: "other-round", eventNumber: 3, trackName: "Suzuka", eventDate: eventTime + 7 * 86400000 },
    ],
    startDate: eventTime - 3600000,
    endDate: eventTime + 86400000,
    drivers: [
      { _id: "at-fault", driverNumber: 34, driverName: "Alex" },
      { _id: "affected", driverName: "Bob", driverNumber: 12 },
    ] as Doc<"drivers">[],
    users: [],
    reports: [],
  };
  const makeMsg = (id: string, trackLine: string, reporter = "Casey Swanseger #84", other = "Dark Xperia #777") => ({
    id,
    authorId: "",
    authorUsername: "",
    timestamp: eventTime,
    url: "",
    content: [
      `Your Name & Car Number: ${reporter}`,
      `Name & Car Number of Other Driver: ${other}`,
      `Track & Race Number: ${trackLine}`,
      "Lap Number & Location: Lap 2 Turn 2",
      "Description: Contact into turn 2.",
    ].join("\n"),
  });

  const analysis = await analyzeMessages([
    makeMsg("other-track", "Git Gud Daytoner"),
    makeMsg("other-series-same-track", "Git Gud Spa R2"),
    makeMsg("other-round", "Suzuka R2"),
    makeMsg("unmatched-fallback-strangers", "Race 2"),
    makeMsg("round-only-strangers", "Round 3 Race 2"),
    makeMsg("matching-event", "Spa R2", "Alex #34", "Bob #12"),
  ], context, false);

  expect(analysis.totalMessages).toBe(6);
  expect(analysis.selfReportMessages).toBe(1);
  expect(analysis.candidates.map((candidate) => candidate.messageId)).toEqual(["matching-event"]);
});

it("matches finalized staff-filed tickets as read-only without marking them auto-linkable", async () => {
  const imola = {
    _id: "imola-event",
    seriesId: "series",
    eventNumber: 2,
    eventDate: eventTime,
    trackName: "Imola",
    races: [{ _id: "imola-r1", raceNumber: 1 }],
  };
  const finalizedReport: EventReport = {
    reportId: "finalized-ticket" as Id<"reports">,
    ticketNumber: 42,
    isFinalized: true,
    isStewardReported: true,
    alreadyLinked: false,
    reportingDriverId: null,
    reportingDriverName: "Nick Kania",
    reportingDriverNumber: null,
    reportedDriverId: "zamora" as Id<"drivers">,
    reportedDriverName: "G. Zamora",
    reportedDriverNumber: 66,
    expectedReportedDriverId: "zamora" as Id<"drivers">,
    expectedEventId: "imola-event" as Id<"events">,
    expectedRaceId: "imola-r1" as Id<"races">,
    eventId: "imola-event",
    raceId: "imola-r1",
    seriesId: "series",
    trackName: "Imola",
    raceNumber: 1,
    lap: "1",
    turn: "1",
    description: "Car 66 drives car 4 off the track through turn 1 causing a loss of 2 positions.",
    status: "finalized",
  };
  const context: EventMatchContext = {
    event: imola,
    events: [imola],
    startDate: eventTime - 3600000,
    endDate: eventTime + 86400000,
    drivers: [
      { _id: "zamora", driverNumber: 66, driverName: "Gaston Zamora" },
      { _id: "tapia", driverNumber: 4, driverName: "Carlos Tapia" },
    ] as Doc<"drivers">[],
    users: [],
    reports: [finalizedReport],
  };
  const analysis = await analyzeMessages([{
    id: "imola-msg",
    authorId: "",
    authorUsername: "",
    timestamp: eventTime,
    url: "",
    content: [
      "Your Name & Car Number: Gaston Zamora #66",
      "Name & Car Number of Other Driver: Carlos Tapia #4",
      "Track & Race Number: Imola Race 1",
      "Lap Number & Location: Lap 1 Turn 1",
      "Description: I tried to slot in behind the BMW and clipped your front bumper.",
    ].join("\n"),
  }], context, false);

  expect(analysis.candidates).toHaveLength(1);
  expect(analysis.candidates[0]).toMatchObject({
    linked: false,
    ticket: { reportId: "finalized-ticket", ticketNumber: 42, isFinalized: true },
    match: {
      matchedReportId: "finalized-ticket",
      confidence: 1,
      autoLinkEligible: false,
    },
  });
  expect(analysis.candidates[0].match?.matchReason).toContain("involved party in description (car #4)");
});

it("blocks auto-linking when the Discord author differs from the named reporting driver and keeps open tickets ahead of finalized ones", async () => {
  const openReport: EventReport = {
    ...report,
    reportId: "open-ticket" as Id<"reports">,
    ticketNumber: 10,
    isFinalized: false,
    expectedReportedDriverId: "at-fault" as Id<"drivers">,
    expectedEventId: "event" as Id<"events">,
    expectedRaceId: "race" as Id<"races">,
  };
  const finalizedReport: EventReport = {
    ...openReport,
    reportId: "finalized-ticket" as Id<"reports">,
    ticketNumber: 9,
    isFinalized: true,
    status: "finalized",
  };
  const context: EventMatchContext = {
    event,
    events: [event],
    startDate: eventTime - 3600000,
    endDate: eventTime + 86400000,
    drivers: [
      { _id: "at-fault", driverNumber: 34, driverName: "Alex", userId: "alex-user" },
      { _id: "affected", driverNumber: 12, driverName: "Bob", userId: "bob-user" },
    ] as Doc<"drivers">[],
    users: [
      { _id: "alex-user", discordId: "111111111111111111", discordUsername: "alex" },
      { _id: "bob-user", discordId: "222222222222222222", discordUsername: "bob" },
    ] as Doc<"users">[],
    reports: [finalizedReport, openReport],
  };

  const valid = await analyzeMessages([{
    id: "valid-msg",
    authorId: "111111111111111111",
    authorUsername: "alex",
    timestamp: eventTime,
    url: "",
    content: [
      "Your Name & Car Number: <@111111111111111111>",
      "Name & Car Number of Other Driver: <@222222222222222222>",
      "Race and Race Number: Spa Race 2",
      "Lap Number and Location: Lap 3 Turn 4",
      `Description of Incident: ${shared.description}`,
    ].join("\n"),
  }], context, false);
  expect(valid.candidates[0]).toMatchObject({
    ticket: { reportId: "open-ticket", isFinalized: false },
    match: { matchedReportId: "open-ticket", autoLinkEligible: true },
  });

  const spoofed = await analyzeMessages([{
    id: "spoofed-msg",
    authorId: "999999999999999999",
    authorUsername: "someone-else",
    timestamp: eventTime,
    url: "",
    content: [
      "Your Name & Car Number: <@111111111111111111>",
      "Name & Car Number of Other Driver: <@222222222222222222>",
      "Race and Race Number: Spa Race 2",
      "Lap Number and Location: Lap 3 Turn 4",
      `Description of Incident: ${shared.description}`,
    ].join("\n"),
  }], context, false);
  expect(spoofed.candidates[0].warnings).toContain("Discord message author does not match the named reporting driver");
  expect(spoofed.candidates[0].match).toMatchObject({
    matchedReportId: null,
    suggestedReportId: "open-ticket",
    autoLinkEligible: false,
  });
});

it("resolves Discord mention tags for display and matches drivers from Discord display names and car numbers", async () => {
  const imola = {
    _id: "imola-event",
    seriesId: "series",
    eventNumber: 2,
    eventDate: eventTime,
    trackName: "Imola",
    races: [{ _id: "imola-r1", raceNumber: 1 }],
  };
  const context: EventMatchContext = {
    event: imola,
    events: [imola],
    startDate: eventTime - 3600000,
    endDate: eventTime + 86400000,
    drivers: [
      { _id: "kreamy", driverNumber: 462, driverName: "Kreamy Von Kreme" },
      { _id: "anthony", driverNumber: 664, driverName: "D. Anthony" },
      { _id: "cunha", driverNumber: 22, driverName: "P. Cunha" },
      { _id: "zamora", driverNumber: 66, driverName: "G. Zamora" },
      { _id: "smith", driverNumber: 99, driverName: "Alex Smith" },
    ] as Doc<"drivers">[],
    users: [],
    reports: [],
  };

  const analysis = await analyzeMessages([
    {
      id: "imola-mentions",
      authorId: "111",
      authorUsername: "kreamy",
      authorDisplayName: "Kreamy Von Kreme #462",
      timestamp: eventTime,
      url: "",
      mentions: [
        { id: "424399112935309322", username: "devinanthony", displayName: "D. Anthony [NRU] #664" },
        { id: "509107580379987978", username: "phylos", displayName: "_Phylos_Cunha" },
        { id: "1547790421558698136", username: "gzamora", displayName: "Gaston Zamora #99" },
      ],
      content: [
        "Your Name & Car Number: <@111>",
        "Name & Car Number of Other Drivers: <@424399112935309322>, <@509107580379987978>, <@1547790421558698136>",
        "Track & Race Number: Imola Race 1",
        "Lap Number & Location: Lap 1 Turn 1",
        "Description: Tapped <@424399112935309322> and collected <@509107580379987978> and <@1547790421558698136>.",
      ].join("\n"),
    },
    {
      id: "imola-typed-car",
      authorId: "222",
      authorUsername: "speedracer",
      authorDisplayName: "SpeedRacer #664",
      timestamp: eventTime + 1000,
      url: "",
      content: [
        "Your Name & Car Number: <@222>",
        "Name & Car Number of Other Driver: Devin Anthony Car 664",
        "Track & Race Number: Imola Race 1",
        "Lap Number & Location: Lap 2 Turn 3",
        "Description: Contact into turn 3.",
      ].join("\n"),
    },
  ], context, false);

  const fromMentions = analysis.candidates.filter((candidate) => candidate.messageId === "imola-mentions");
  expect(fromMentions.map((candidate) => ({
    reportingId: candidate.reportingDriver.driverId,
    reportedId: candidate.reportedDriver.driverId,
    reportedName: candidate.reportedDriver.name,
    reportedNumber: candidate.reportedDriver.carNumber,
    warnings: candidate.warnings,
  }))).toEqual([
    { reportingId: "kreamy", reportedId: "anthony", reportedName: "D. Anthony", reportedNumber: 664, warnings: [] },
    { reportingId: "kreamy", reportedId: "cunha", reportedName: "P. Cunha", reportedNumber: 22, warnings: [] },
    { reportingId: "kreamy", reportedId: "zamora", reportedName: "G. Zamora", reportedNumber: 66, warnings: [] },
  ]);
  expect(fromMentions[0].displayDescription).toBe(
    "Tapped @D. Anthony [NRU] #664 and collected @_Phylos_Cunha and @Gaston Zamora #99.",
  );
  expect(fromMentions[0].parsed.description).toContain("<@424399112935309322>");

  const fromTyped = analysis.candidates.find((candidate) => candidate.messageId === "imola-typed-car")!;
  expect(fromTyped.reportingDriver).toMatchObject({ driverId: "anthony", name: "D. Anthony", carNumber: 664 });
  expect(fromTyped.reportedDriver).toMatchObject({ driverId: "anthony", name: "D. Anthony", carNumber: 664 });
  expect(fromTyped.warnings).toEqual([]);
});

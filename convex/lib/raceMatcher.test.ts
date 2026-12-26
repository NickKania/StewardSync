import { describe, expect, it } from "bun:test";
import { matchRace, matchTrack, normalizeTrackName, type EventWithRaces } from "./raceMatcher";
import { parseSelfReportMessage } from "./selfReportParser";

const EVENT_TIME = Date.UTC(2026, 4, 9);
const EVENT: EventWithRaces = {
  _id: "round-1", seriesId: "series", eventNumber: 1, eventDate: EVENT_TIME, trackName: "Nürburgring GP",
  races: [{ _id: "round-1-race-1", raceNumber: 1 }, { _id: "round-1-race-2", raceNumber: 2 }],
};
const REPEAT: EventWithRaces = {
  ...EVENT, _id: "round-4", eventNumber: 4, eventDate: EVENT_TIME + 14 * 86_400_000,
  races: [{ _id: "round-4-race-1", raceNumber: 1 }],
};

describe("race matching", () => {
  it.each([
    ["N-ring,", "n ring"],
    ["Nubruring, AM", "nubruring"],
    ["Nürburgring", "nurburgring"],
    ["Rookies PRO", ""],
    ["AM split", ""],
    ["Brands Hatch GP, Rookies PRO", "brands hatch gp"],
  ])("normalizes %s", (track, normalized) => {
    expect(normalizeTrackName(track)).toBe(normalized);
  });

  it.each([
    ["N-ring,", "Nürburgring GP"],
    ["Bathurst", "Mount Panorama"],
    ["Oulton", "Oulton Park"],
    ["Slovakia", "Slovakiaring"],
  ])("resolves %s and %s as the same track", (alias, trackName) => {
    const [race] = EVENT.races;
    expect(matchRace(alias, race.raceNumber, [{ ...EVENT, trackName }])).toMatchObject({
      eventId: EVENT._id, raceId: race._id, matchType: "exact", autoLinkEligible: true,
    });
  });

  it("finds a plausible track from the exported typo and holds it for confirmation", () => {
    const match = matchRace("Nubruring, AM", 2, [EVENT]);
    expect(match).toMatchObject({
      eventId: EVENT._id, raceId: "round-1-race-2", matchType: "fuzzy", autoLinkEligible: false,
    });
    expect(match!.confidence).toBeGreaterThan(0);
    expect(match!.confidence).toBeLessThan(0.85);
  });

  it.each(["Brands Hatch GP", "Silverstone GP"])("does not use the GP suffix to match %s to Nürburgring", (track) => {
    expect(matchTrack(track, "Nürburgring GP")).toBeNull();
    expect(matchTrack("GP", track)).toBeNull();
    expect(matchRace(track, 2, [EVENT], { targetEventId: EVENT._id })).toBeNull();
  });

  it("determines the occurrence of a repeated track before checking the session", () => {
    expect(matchRace("Nürburgring GP", 2, [EVENT, REPEAT], {
      timestamp: REPEAT.eventDate, targetEventId: REPEAT._id,
    })).toMatchObject({ eventId: REPEAT._id, raceId: null, autoLinkEligible: false });

    expect(matchRace("Nürburgring GP", 2, [REPEAT, EVENT], {
      timestamp: EVENT_TIME, targetEventId: REPEAT._id,
    })).toMatchObject({ eventId: EVENT._id, raceId: "round-1-race-2", autoLinkEligible: false });

    expect(matchRace("Nürburgring GP", 2, [REPEAT, EVENT], {
      targetEventId: EVENT._id,
    })).toMatchObject({ eventId: EVENT._id, autoLinkEligible: false });
  });

  it("uses an explicit round without a track and bounds the match confidence", () => {
    const content = [
      "Your Name & Car Number: #22",
      "Name & Car Number of Other Driver: #11",
      "Race and Race Number: Rd. 1 Race 2",
      "Lap Number and Location: Lap 10 Turn 15",
      "Description of Incident: I spun under braking.",
    ].join("\n");
    const { track, raceNumber, roundNumber } = parseSelfReportMessage(content).data!.raceInfo;
    const match = matchRace(track, raceNumber, [REPEAT, EVENT], { roundNumber, targetEventId: EVENT._id, timestamp: EVENT_TIME });
    expect(match).toMatchObject({ eventId: EVENT._id, raceId: "round-1-race-2", autoLinkEligible: true });
    expect(match!.confidence).toBeLessThanOrEqual(1);
    expect(matchRace(track, raceNumber, [REPEAT], { roundNumber })).toBeNull();

    const exact = matchRace(EVENT.trackName, raceNumber, [EVENT], { roundNumber, timestamp: EVENT_TIME });
    expect(exact).toMatchObject({ confidence: 1, autoLinkEligible: true });
  });

  it.each(["", "Rookies PRO", "AM split"])("uses the target event for track input %j inside the scan window", (track) => {
    const window = { targetEventId: EVENT._id, startDate: EVENT_TIME, endDate: EVENT_TIME + 1000 };
    expect(matchRace(track, 2, [REPEAT, EVENT], { ...window, timestamp: EVENT_TIME })).toMatchObject({
      eventId: EVENT._id, raceId: "round-1-race-2", matchType: "fallback", autoLinkEligible: false,
    });
    expect(matchRace(track, 2, [REPEAT, EVENT], { ...window, timestamp: window.endDate })).toBeNull();
  });

  it("requires session confirmation when the selected round has several races and no race number was supplied", () => {
    expect(matchRace(EVENT.trackName, null, [EVENT])).toMatchObject({
      eventId: EVENT._id, raceId: null, raceNumber: null, autoLinkEligible: false,
    });
    expect(matchRace(REPEAT.trackName, null, [REPEAT])).toMatchObject({
      eventId: REPEAT._id, raceId: "round-4-race-1", raceNumber: 1, autoLinkEligible: true,
    });
  });

  it("rejects messages naming a different active series and strips the matching series prefix", () => {
    const daytona: EventWithRaces = {
      _id: "daytona-1", seriesId: "git-gud", eventNumber: 1, eventDate: EVENT_TIME, trackName: "Daytona",
      races: [{ _id: "daytona-r1", raceNumber: 1 }],
    };
    const suzuka: EventWithRaces = {
      _id: "suzuka-1", seriesId: "gt3-sprint", eventNumber: 1, eventDate: EVENT_TIME, trackName: "Suzuka",
      races: [{ _id: "suzuka-r1", raceNumber: 1 }],
    };
    expect(matchRace("Git Gud Daytoner", null, [suzuka], {
      targetEventId: suzuka._id, seriesName: "GT3 Sprint", otherSeriesNames: ["Git Gud"], timestamp: EVENT_TIME,
    })).toBeNull();
    expect(matchRace("Git Gud Daytona", 1, [daytona], {
      targetEventId: daytona._id, seriesName: "GT3 Sprint", otherSeriesNames: ["Git Gud"], timestamp: EVENT_TIME,
    })).toBeNull();
    expect(matchRace("Git Gud Daytona", 1, [daytona], {
      targetEventId: daytona._id, seriesName: "GT3 Sprint Season 4", otherSeriesNames: ["Git Gud Season 4"], timestamp: EVENT_TIME,
    })).toBeNull();
    expect(matchRace("GT3 Cup Season 2 Daytona", 1, [daytona], {
      targetEventId: daytona._id, seriesName: "GT3 Cup Season 1", otherSeriesNames: ["GT3 Cup Season 2"], timestamp: EVENT_TIME,
    })).toBeNull();
    expect(matchRace("GT3 Cup Season 1 Daytona", 1, [daytona], {
      targetEventId: daytona._id, seriesName: "GT3 Cup Season 1", otherSeriesNames: ["GT3 Cup Season 2"], timestamp: EVENT_TIME,
    })).toMatchObject({ eventId: daytona._id, raceId: "daytona-r1", matchType: "exact" });
    expect(matchRace("Git Gud Daytoner", 1, [daytona], {
      targetEventId: daytona._id, seriesName: "Git Gud Season 4", otherSeriesNames: ["GT3 Sprint Season 4"], timestamp: EVENT_TIME,
    })).toMatchObject({ eventId: daytona._id, raceId: "daytona-r1", matchType: "fuzzy" });
  });
});

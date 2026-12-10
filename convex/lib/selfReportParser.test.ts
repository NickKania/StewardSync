import { describe, expect, it } from "bun:test";
import { isSelfReportFormat, parseSelfReportMessage, parseSelfReportMessages } from "./selfReportParser";

function incident({
  author = "<@100001>",
  other = "<@!200002>",
  race = "Nürburgring Race 2",
  location = "Lap 1 Turn 3",
  description = "I locked the brakes and hit the other car.",
} = {}) {
  return [
    `Your Name & Car Number: ${author}`,
    `Name & Car Number of Other Driver: ${other}`,
    `Race and Race Number: ${race}`,
    `Lap Number and Location: ${location}`,
    `Description of Incident: ${description}`,
  ].join("\n");
}

describe("Discord self-report parsing", () => {
  it("keeps two complete blocks and their descriptions in message order", () => {
    const first = incident({ other: "<@!200002> #716", race: "Rd. 1 Race 2", description: "First incident.\nI lost the rear." });
    const second = incident({ author: "<@300003>", other: "<@400004>", race: "Nurb GP R1", description: "Second incident." });
    const content = `Today's self-reports\r\n${first}\r\n\r\n${second}`;
    const result = parseSelfReportMessages(content);
    expect(result).toMatchObject({
      success: true, errors: [],
      data: [
        {
          blockIndex: 0, reportingDiscordId: "100001", reportedDiscordIds: ["200002"], reportedCarNumbers: [716],
          raceInfo: { track: "", roundNumber: 1, raceNumber: 2 }, description: "First incident.\nI lost the rear.", rawContent: first,
        },
        {
          blockIndex: 1, reportingDiscordId: "300003", reportedDiscordIds: ["400004"],
          raceInfo: { track: "Nurb GP", raceNumber: 1 }, description: "Second incident.", rawContent: second,
        },
      ],
    });
    expect(parseSelfReportMessage(content).data).toEqual(result.data[0]);
  });

  it("records an incomplete block without losing a later valid block", () => {
    const content = `Your Name & Car Number: <@100001>\n\n${incident()}`;
    expect(parseSelfReportMessages(content)).toMatchObject({
      success: true, errors: ["Block 1: Missing template line 2"], data: [{ blockIndex: 1 }],
    });
  });

  it("splits consecutive Discord mentions and strips each mention from its driver's details", () => {
    const result = parseSelfReportMessage(incident({
      other: "<@!200002> Morgan #716 <@!300003> #34 Alex, <@400004>, <@!200002>",
    })).data;
    expect(result).toMatchObject({
      reportedDiscordId: "200002",
      reportedDiscordIds: ["200002", "300003", "400004"],
      reportedDriverName: "Morgan",
      reportedCarNumbers: [716, 34],
    });
    expect(result?.otherDrivers).toEqual([
      { discordId: "200002", name: "Morgan", carNumber: 716 },
      { discordId: "300003", name: "Alex", carNumber: 34 },
      { discordId: "400004" },
      { discordId: "200002" },
    ]);
  });

  it.each(["Alex 34", "#34 Alex"])("reads a car number next to a name in %s", (author) => {
    const result = parseSelfReportMessage(incident({ author, other: "#716, @example_driver." }), "500005").data;
    expect(result).toMatchObject({
      reportingDiscordId: "500005", reportingDriverName: "Alex", reportingCarNumber: 34,
      otherDrivers: [{ carNumber: 716 }, { username: "example_driver" }],
    });
  });

  it("accepts fixture mentions when Local Test Mode is enabled", () => {
    const content = incident({ author: "<@test-mode-driver_2>", other: "<@!test-mode-driver>" });
    expect(parseSelfReportMessage(content, undefined, true).data).toMatchObject({
      reportingDiscordId: "test-mode-driver_2", reportedDiscordIds: ["test-mode-driver"],
    });
    expect(parseSelfReportMessage(content, "500005").data).toMatchObject({
      reportingDiscordId: "500005", reportedDiscordIds: [],
    });
  });

  it("accepts numbered, quoted and bold labels, a misspelled location label and a spaced description colon", () => {
    const content = [
      "> **1. Your Name & Car Number:**",
      "**2. Name & Car Number of Other Drivers:** <@!200002>",
      "3) Race and Race Number: Nurburgring Race 2",
      "4: Lap Numer and Location: Lap 5 Turn 7",
      "5. Description of Incident : I lost the rear.",
      "  I checked the replay after the race.",
    ].join("\n");
    expect(isSelfReportFormat(content)).toBe(true);
    expect(parseSelfReportMessage(content, "100001").data).toMatchObject({
      reportingDiscordId: "100001", lap: "5", turn: "7",
      description: "I lost the rear.\n  I checked the replay after the race.",
    });
  });

  // Race and location labels below reproduce formats from the Discord export with synthetic drivers and prose.
  it.each([
    ["Race 2 PRO", { track: "PRO", raceNumber: 2 }],
    ["Rd. 1 Race 2", { track: "", roundNumber: 1, raceNumber: 2 }],
    ["Race 1 Race 2", { track: "", raceNumber: 2 }],
    ["Nurb GP R2", { track: "Nurb GP", raceNumber: 2 }],
    ["N-ring, R2", { track: "N-ring", raceNumber: 2 }],
    ["Nubruring, AM R1", { track: "Nubruring, AM", raceNumber: 1 }],
    ["AM split race 2", { track: "AM split", raceNumber: 2 }],
    ["Nürburgring", { track: "Nürburgring", raceNumber: null }],
  ])("reads the race information from %s", (race, expected) => {
    expect(parseSelfReportMessage(incident({ race })).data?.raceInfo).toEqual(expected);
  });

  it.each([
    ["Lap , Turn 3", "", "3"],
    ["Last lap T7", "last", "7"],
    ["Lap 1 Turn 0", "1", "0"],
    ["lap 14 t5(?)", "14", "5"],
    ["L16 T5", "16", "5"],
    ["T5/6", "", "5/6"],
    ["Lap 4, Corkscrew Exit", "4", "Corkscrew Exit"],
    ["unknown", "8", "6"],
  ])("extracts lap and turn from %s", (location, lap, turn) => {
    const description = "After checking the replay, I saw the contact on lap 8 at Turn 6.";
    expect(parseSelfReportMessage(incident({ location, description })).data).toMatchObject({ lap, turn });
  });

  it("parses Track & Race Number, Lap Number & Location, short Description, multi-word @mentions, and named corners", () => {
    const content = [
      "Your name & car number: @Kreamy Von Kreme #462 ",
      "Name & Car Number of other driver: @Dixon #85 ",
      "Track & Race Number: Laguna Seca R1",
      "Lap Number & Location: Lap 4, Corkscrew Exit",
      "Description: My wheel disconnected as I was exiting the Corkscrew and I tried to pull over to reset it, only to hit the curb and launch myself back onto the racetrack.  Sorry man...",
    ].join("\n");
    expect(isSelfReportFormat(content)).toBe(true);
    const result = parseSelfReportMessages(content);
    expect(result).toMatchObject({
      success: true,
      errors: [],
      data: [{
        blockIndex: 0,
        reportingDriverName: "Kreamy Von Kreme",
        reportingCarNumber: 462,
        otherDrivers: [{ username: "Dixon", carNumber: 85 }],
        reportedCarNumbers: [85],
        raceInfo: { track: "Laguna Seca", raceNumber: 1 },
        lap: "4",
        turn: "Corkscrew Exit",
        description: "My wheel disconnected as I was exiting the Corkscrew and I tried to pull over to reset it, only to hit the curb and launch myself back onto the racetrack.  Sorry man...",
      }],
    });
  });

  it("extracts car numbers prefixed with Car / No. without leaving the keyword in the driver name", () => {
    const result = parseSelfReportMessage(incident({
      author: "Devin Anthony Car 664",
      other: "Gaston Zamora No. 66, Carlos Tapia Car #4",
    }));
    expect(result.data).toMatchObject({
      reportingDriverName: "Devin Anthony",
      reportingCarNumber: 664,
      otherDrivers: [
        { name: "Gaston Zamora", carNumber: 66 },
        { name: "Carlos Tapia", carNumber: 4 },
      ],
      reportedCarNumbers: [66, 4],
    });
  });
});

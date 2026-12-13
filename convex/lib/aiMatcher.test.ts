import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { JEV_API_URL, JEV_MODEL, matchSelfReportsWithAI, type AIReportInput, type AISelfReportInput } from "./aiMatcher";
import { matchSelfReportsDeterministic } from "./deterministicMatcher";

const INCIDENT = {
  seriesId: "series", eventId: "event", raceId: "race-1", raceNumber: 1, trackName: "Spa",
  lap: "3", turn: "4", description: "I locked the brakes at the hairpin.",
  reportingDriverName: null, reportingDriverNumber: null, reportedDriverName: null, reportedDriverNumber: null,
};
const SELF_REPORT: AISelfReportInput = {
  ...INCIDENT, candidateId: "candidate", messageId: "message", messageUrl: "",
  reportingDriverId: "at-fault", reportedDriverId: "affected",
};
const TICKET: AIReportInput = {
  ...INCIDENT, reportId: "ticket", status: "pending",
  reportingDriverId: "affected", reportedDriverId: "at-fault",
};

function jevResponse(choice: string, confidence = 0.91, probabilities: Record<string, number> = { [choice]: 0.94, no_match: 0.06 }) {
  return Response.json({
    model: "jev-1.14.0",
    answers: {
      matched_ticket: {
        type: "choice",
        choice,
        confidence,
        probabilities,
      },
    },
  });
}

describe("hybrid self-report matching with Jev", () => {
  let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
  let jevKey: string | undefined;
  let typesafeKey: string | undefined;
  let testMode: string | undefined;

  beforeEach(() => {
    jevKey = process.env["JEV_API_KEY"];
    typesafeKey = process.env["TYPESAFE_API_KEY"];
    testMode = process.env["STEWARDSYNC_TEST_MODE"];
    process.env["JEV_API_KEY"] = "test-jev-key";
    delete process.env["TYPESAFE_API_KEY"];
    process.env["STEWARDSYNC_TEST_MODE"] = "false";
    fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(jevResponse("ticket_0"));
  });

  afterEach(() => {
    fetchMock.mockRestore();
    if (jevKey === undefined) delete process.env["JEV_API_KEY"];
    else process.env["JEV_API_KEY"] = jevKey;
    if (typesafeKey === undefined) delete process.env["TYPESAFE_API_KEY"];
    else process.env["TYPESAFE_API_KEY"] = typesafeKey;
    if (testMode === undefined) delete process.env["STEWARDSYNC_TEST_MODE"];
    else process.env["STEWARDSYNC_TEST_MODE"] = testMode;
  });

  it("skips the Jev request when deterministic matching already accepted the candidate", async () => {
    const [match] = await matchSelfReportsWithAI([SELF_REPORT], [TICKET]);
    expect(match).toMatchObject({ matchedReportId: TICKET.reportId, autoLinkEligible: true, matcherUsed: "deterministic" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [{ reportingDriverId: undefined }, "at-fault identity requires confirmation"],
    [{ lap: "12" }, "conflicting laps"],
    [{ turn: "10" }, "conflicting turns"],
  ])("keeps a confident Jev suggestion manual when %j holds deterministic matching", async (change, reason) => {
    const [match] = await matchSelfReportsWithAI([{ ...SELF_REPORT, ...change }], [TICKET]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(JEV_API_URL);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.model).toBe(JEV_MODEL);
    expect(body.questions.matched_ticket.type).toBe("choice");
    expect(Object.keys(body.questions.matched_ticket.criteria)).toEqual(["ticket_0", "no_match"]);
    expect(match).toMatchObject({
      matcherUsed: "ai", suggestedReportId: TICKET.reportId, matchedReportId: null, confidence: 0.91, autoLinkEligible: false,
    });
    expect(match.matchReason).toContain(reason);
    expect(match.matchReason).toContain("Jev (jev-1.14.0)");
  });

  it.each(["hallucinated-ticket", "ticket_1"])("rejects Jev choice %s outside the allowed candidate tickets", async (choice) => {
    const reports = [TICKET, { ...TICKET, reportId: "linked-ticket", alreadyLinked: true }];
    const input = [{ ...SELF_REPORT, reportingDriverId: undefined }];
    fetchMock.mockResolvedValue(jevResponse(choice));
    expect(await matchSelfReportsWithAI(input, reports)).toEqual(matchSelfReportsDeterministic(input, reports));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(Object.keys(body.questions.matched_ticket.criteria)).toEqual(["ticket_0", "no_match"]);
  });

  it("removes the suggestion when Jev returns a confident no_match", async () => {
    const input = [{ ...SELF_REPORT, lap: "", turn: "", description: "Unrelated pit exit brush." }];
    expect(matchSelfReportsDeterministic(input, [TICKET])[0].suggestedReportId).toBe(TICKET.reportId);
    fetchMock.mockResolvedValue(jevResponse("no_match", 0.96, { ticket_0: 0.02, no_match: 0.98 }));
    const [match] = await matchSelfReportsWithAI(input, [TICKET]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(match).toEqual({
      candidateId: SELF_REPORT.candidateId!,
      messageId: SELF_REPORT.messageId,
      matchedReportId: null,
      confidence: 0,
      autoLinkEligible: false,
      noMatchConfirmed: true,
      matchReason: "AI: Jev (jev-1.14.0) ruled out candidate tickets (98% prob, 96% confidence)",
      matcherUsed: "ai",
    });
    expect(match.suggestedReportId).toBeUndefined();
  });

  it("keeps the deterministic result when Jev returns a low-confidence no_match", async () => {
    const input = [{ ...SELF_REPORT, lap: "", turn: "", description: "Unrelated pit exit brush." }];
    fetchMock.mockResolvedValue(jevResponse("no_match", 0.45, { ticket_0: 0.45, no_match: 0.55 }));
    expect(await matchSelfReportsWithAI(input, [TICKET])).toEqual(matchSelfReportsDeterministic(input, [TICKET]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("supports TYPESAFE_API_KEY when JEV_API_KEY is unset", async () => {
    delete process.env["JEV_API_KEY"];
    process.env["TYPESAFE_API_KEY"] = "test-typesafe-key";
    const [match] = await matchSelfReportsWithAI([{ ...SELF_REPORT, turn: "10" }], [TICKET]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer test-typesafe-key");
    expect(match.matcherUsed).toBe("ai");
  });

  it("keeps deterministic results when the provider fails", async () => {
    const input = [{ ...SELF_REPORT, turn: "10" }];
    fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await matchSelfReportsWithAI(input, [TICKET])).toEqual(matchSelfReportsDeterministic(input, [TICKET]));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps deterministic results when AI is disabled, the key is absent or Local Test Mode is enabled", async () => {
    const input = [{ ...SELF_REPORT, turn: "10" }];
    const expected = matchSelfReportsDeterministic(input, [TICKET]);
    expect(await matchSelfReportsWithAI(input, [TICKET], false, false)).toEqual(expected);
    process.env["STEWARDSYNC_TEST_MODE"] = "true";
    expect(await matchSelfReportsWithAI(input, [TICKET])).toEqual(expected);
    process.env["STEWARDSYNC_TEST_MODE"] = "false";
    delete process.env["JEV_API_KEY"];
    delete process.env["TYPESAFE_API_KEY"];
    expect(await matchSelfReportsWithAI(input, [TICKET])).toEqual(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

export interface AISelfReportInput {
  messageId: string;
  messageUrl: string;
  reportingDriverName: string | null;
  reportingDriverNumber: number | null;
  reportedDriverName: string | null;
  reportedDriverNumber: number | null;
  trackName: string;
  raceNumber: number;
  lap: string;
  turn: string;
  description: string;
}

export interface AIReportInput {
  reportId: string;
  reportingDriverName: string | null;
  reportingDriverNumber: number | null;
  reportedDriverName: string | null;
  reportedDriverNumber: number | null;
  trackName: string;
  raceNumber: number;
  lap: string;
  turn: string;
  description: string;
  status: string;
}

export interface AIMatchResult {
  messageId: string;
  matchedReportId: string | null;
  confidence: number;
  matchReason: string;
}

export interface AIMatchResponse {
  matches: AIMatchResult[];
}

const SYSTEM_PROMPT = `You are a racing incident report matching assistant. Your task is to match self-reports from Discord drivers to existing incident reports in a stewarding system.

MATCHING CRITERIA (in order of importance):
1. **Reported driver** - The driver who was reported/affected (most important)
2. **Track/Event** - The track name or event should match or be very similar
3. **Lap and Turn** - The location of the incident on track
4. **Race number** - Which race in the event (Race 1, Race 2, etc.)
5. **Description similarity** - Similar incident descriptions

TRACK NAME VARIATIONS TO CONSIDER:
- "Nurb", "Nurb GP", "Nurburgring", "N-ring" all refer to Nurburgring
- "Spa" = Spa-Francorchamps
- Similar abbreviations and nicknames are common

MATCHING RULES:
- A self-report is where a driver admits fault for an incident with another driver
- Match the REPORTED driver (the other driver mentioned) to existing reports
- The reporting driver in self-report often matches reported driver in official reports
- If lap/turn is "unknown" or empty, still try to match based on drivers and track
- Confidence should be 0-1:
  - 0.9-1.0: Perfect match (same drivers, track, lap, turn)
  - 0.7-0.9: Strong match (same reported driver, track, similar location)
  - 0.5-0.7: Moderate match (same reported driver and track)
  - 0.3-0.5: Weak match (only track or driver matches)
  - Below 0.3: No meaningful match, return null

RESPONSE FORMAT:
Return a JSON object with a "matches" array. For each self-report, provide:
- messageId: The original message ID
- matchedReportId: The matching report ID, or null if no match
- confidence: 0-1 score
- matchReason: Brief explanation of why this matches or doesn't match`;

export async function matchSelfReportsWithAI(
  selfReports: AISelfReportInput[],
  existingReports: AIReportInput[],
  debug: boolean = false,
): Promise<AIMatchResult[]> {
  if (selfReports.length === 0) {
    return [];
  }

  if (existingReports.length === 0) {
    return selfReports.map((sr) => ({
      messageId: sr.messageId,
      matchedReportId: null,
      confidence: 0,
      matchReason: "No reports to match against",
    }));
  }

  const apiKey = process.env["ZAI_API_KEY"];
  if (!apiKey) {
    const { matchSelfReportsDeterministic } = await import("./deterministicMatcher");
    return matchSelfReportsDeterministic(selfReports, existingReports, debug);
  }

  const userPrompt = `Match the following self-reports to existing incident reports.

SELF-REPORTS (from Discord):
${JSON.stringify(selfReports, null, 2)}

EXISTING REPORTS (from stewarding system):
${JSON.stringify(existingReports, null, 2)}

Return a JSON object with a "matches" array containing match results for each self-report.`;

  try {
    const response = await fetch(
      "https://api.z.ai/api/paas/v4/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "GLM-4.7-Flash",
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: userPrompt },
          ],
          response_format: { type: "json_object" },
          temperature: 0.3,
          max_tokens: 4096,
        }),
        signal: AbortSignal.timeout(120000),
      },
    );

    if (!response.ok) {
      const { matchSelfReportsDeterministic } = await import("./deterministicMatcher");
      return matchSelfReportsDeterministic(selfReports, existingReports, debug);
    }

    const data = await response.json();
    const content = data.choices?.[0]?.message?.content;

    if (!content) {
      const { matchSelfReportsDeterministic } = await import("./deterministicMatcher");
      return matchSelfReportsDeterministic(selfReports, existingReports, debug);
    }

    let parsed: AIMatchResponse;
    try {
      parsed = JSON.parse(content);
    } catch {
      const { matchSelfReportsDeterministic } = await import("./deterministicMatcher");
      return matchSelfReportsDeterministic(selfReports, existingReports, debug);
    }

    const matches = parsed.matches || [];

    return selfReports.map((sr) => {
      const match = matches.find((m: AIMatchResult) => m.messageId === sr.messageId);
      if (match) {
        return {
          messageId: sr.messageId,
          matchedReportId: match.matchedReportId,
          confidence: match.confidence ?? 0,
          matchReason: match.matchReason ?? "AI matched",
        };
      }
      return {
        messageId: sr.messageId,
        matchedReportId: null,
        confidence: 0,
        matchReason: "No match found",
      };
    });
  } catch {
    const { matchSelfReportsDeterministic } = await import("./deterministicMatcher");
    return matchSelfReportsDeterministic(selfReports, existingReports, debug);
  }
}

import {
  assignDeterministicMatches,
  expandSelfReportInputs,
  MIN_MATCH_CONFIDENCE,
  scoreSelfReportPairs,
} from "./deterministicMatcher";
import { isTestModeEnabled } from "./testMode";

interface MatchInput {
  reportingDriverId?: string | null;
  reportingDiscordId?: string | null;
  reportingUsername?: string | null;
  reportingDriverName: string | null;
  reportingDriverNumber: number | null;
  reportedDriverId?: string | null;
  reportedDiscordId?: string | null;
  reportedUsername?: string | null;
  reportedDriverName: string | null;
  reportedDriverNumber: number | null;
  seriesId?: string;
  eventId?: string;
  trackName: string;
  raceNumber: number | null;
  raceId?: string;
  lap: string;
  turn: string;
  description: string;
}

export interface AISelfReportInput extends MatchInput {
  candidateId?: string;
  messageId: string;
  raceMatchEligible?: boolean;
  messageUrl: string;
  reportedDriverIds?: readonly string[];
  reportedDiscordIds?: readonly string[];
  reportedCarNumbers?: readonly number[];
}

export interface AIReportInput extends MatchInput {
  reportId: string;
  raceNumber: number;
  isStewardReported?: boolean;
  alreadyLinked?: boolean;
  status: string;
}

export interface AIMatchResult {
  candidateId: string;
  messageId: string;
  matchedReportId: string | null;
  suggestedReportId?: string;
  confidence: number;
  autoLinkEligible: boolean;
  noMatchConfirmed?: boolean;
  matchReason: string;
  matcherUsed: "deterministic" | "ai";
}

interface AIMatchChoice {
  kind: "match";
  candidateId: string;
  matchedReportId: string;
  confidence: number;
  probability: number;
  matchReason: string;
}

interface AINoMatchChoice {
  kind: "no_match";
  candidateId: string;
  confidence: number;
  probability: number;
  matchReason: string;
}

type JevDecision = AIMatchChoice | AINoMatchChoice;

interface JevChoiceAnswer {
  type?: unknown;
  choice?: unknown;
  confidence?: unknown;
  probabilities?: Record<string, unknown>;
}

interface JevSystemOneResponse {
  model?: unknown;
  answers?: {
    matched_ticket?: JevChoiceAnswer;
  };
}

export const JEV_API_URL = "https://api.typesafe.ai/v1/systemone";
export const JEV_MODEL = "jev-latest";

const NO_MATCH_OPTION = "no_match";
const JEV_INSTRUCTIONS =
  "Select which StewardSync incident ticket corresponds to this Discord self-report, or choose no_match if uncertain. " +
  "In a Discord self-report, the person filing it is admitting fault and corresponds to the ticket's reported (accused) driver. " +
  "The other affected driver in Discord usually corresponds to the ticket's reporter, unless the ticket is staff-filed (in which case the affected driver's car number or name may appear in the ticket description). " +
  "Prioritize exact driver/Discord IDs and car numbers over names, then race session, lap, turn, and matching incident descriptions.";

function formatDriver(parts: {
  name?: string | null;
  number?: number | null;
  driverId?: string | null;
  discordId?: string | null;
  username?: string | null;
}): string {
  const tokens: string[] = [];
  if (parts.name) tokens.push(parts.name);
  if (parts.number !== null && parts.number !== undefined) tokens.push(`#${parts.number}`);
  if (parts.driverId) tokens.push(`driverId=${parts.driverId}`);
  if (parts.discordId) tokens.push(`discordId=${parts.discordId}`);
  if (parts.username) tokens.push(`@${parts.username}`);
  return tokens.length ? tokens.join(", ") : "Unknown";
}

function buildJevState(slot: AISelfReportInput): string {
  const atFault = formatDriver({
    name: slot.reportingDriverName,
    number: slot.reportingDriverNumber,
    driverId: slot.reportingDriverId,
    discordId: slot.reportingDiscordId,
    username: slot.reportingUsername,
  });
  const other = formatDriver({
    name: slot.reportedDriverName,
    number: slot.reportedDriverNumber,
    driverId: slot.reportedDriverId,
    discordId: slot.reportedDiscordId,
    username: slot.reportedUsername,
  });
  const race = slot.raceNumber !== null ? `Race ${slot.raceNumber}` : "Race unspecified";
  const location = [
    slot.lap ? `Lap ${slot.lap}` : "Lap unknown",
    slot.turn ? `Turn ${slot.turn}` : "Turn unknown",
  ].join(", ");
  return [
    "Discord Self-Report:",
    `At-fault driver admitting fault: ${atFault}`,
    `Other affected driver: ${other}`,
    `Track & Session: ${slot.trackName || "Unknown"}, ${race}, ${location}`,
    `Description: ${slot.description.slice(0, 800)}`,
  ].join("\n");
}

function buildTicketCriterion(report: AIReportInput): string {
  const accused = formatDriver({
    name: report.reportedDriverName,
    number: report.reportedDriverNumber,
    driverId: report.reportedDriverId,
    discordId: report.reportedDiscordId,
    username: report.reportedUsername,
  });
  const reporter = report.isStewardReported
    ? "Staff-filed ticket"
    : formatDriver({
        name: report.reportingDriverName,
        number: report.reportingDriverNumber,
        driverId: report.reportingDriverId,
        discordId: report.reportingDiscordId,
        username: report.reportingUsername,
      });
  const location = [
    report.lap ? `Lap ${report.lap}` : "Lap unknown",
    report.turn ? `Turn ${report.turn}` : "Turn unknown",
  ].join(", ");
  return [
    `Reported (accused) driver: ${accused}.`,
    `Reporter: ${reporter}.`,
    `Track & Session: ${report.trackName || "Unknown"}, Race ${report.raceNumber}, ${location}.`,
    `Description: ${report.description.slice(0, 800)}`,
  ].join(" ");
}

function getJevApiKey(): string | undefined {
  return process.env["JEV_API_KEY"] || process.env["TYPESAFE_API_KEY"] || undefined;
}

function formatJevReason(
  action: "selected ticket" | "ruled out candidate tickets",
  model: string,
  confidence: number,
  probability?: number,
): string {
  const confPct = Math.round(confidence * 100);
  if (probability !== undefined) {
    return `Jev (${model}) ${action} (${Math.round(probability * 100)}% prob, ${confPct}% confidence)`;
  }
  return `Jev (${model}) ${action} (${confPct}% confidence)`;
}

function extractScores(
  answer: JevChoiceAnswer,
  choiceKey: string,
): { confidence: number; probability?: number } | null {
  const rawProbability = answer.probabilities?.[choiceKey];
  const probability =
    typeof rawProbability === "number" && Number.isFinite(rawProbability) && rawProbability >= 0 && rawProbability <= 1
      ? rawProbability
      : undefined;
  const rawConfidence = answer.confidence;
  const confidence =
    typeof rawConfidence === "number" && Number.isFinite(rawConfidence) && rawConfidence >= 0 && rawConfidence <= 1
      ? rawConfidence
      : probability;

  if (confidence === undefined || confidence < MIN_MATCH_CONFIDENCE) return null;
  if (probability !== undefined && probability < MIN_MATCH_CONFIDENCE) return null;
  return { confidence, probability };
}

async function queryJevForCandidate(
  selfReport: AISelfReportInput,
  reports: AIReportInput[],
  apiKey: string,
  timeoutMs: number,
): Promise<JevDecision | null> {
  const keyToReportId = new Map<string, string>();
  const criteria: Record<string, string> = {};
  for (let i = 0; i < reports.length; i++) {
    const key = `ticket_${i}`;
    keyToReportId.set(key, reports[i].reportId);
    criteria[key] = buildTicketCriterion(reports[i]);
  }
  criteria[NO_MATCH_OPTION] = "None of the listed StewardSync tickets clearly matches this Discord self-report incident.";

  const response = await fetch(JEV_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: JEV_MODEL,
      state: buildJevState(selfReport),
      questions: {
        matched_ticket: {
          type: "choice",
          instructions: JEV_INSTRUCTIONS,
          criteria,
        },
      },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = (await response.json()) as JevSystemOneResponse;
  const answer = body.answers?.matched_ticket;
  if (!answer || typeof answer.choice !== "string") {
    throw new Error("Missing matched_ticket choice");
  }

  const modelName = typeof body.model === "string" && body.model.trim() ? body.model.trim() : JEV_MODEL;

  if (answer.choice === NO_MATCH_OPTION) {
    const scores = extractScores(answer, NO_MATCH_OPTION);
    if (!scores) return null;
    return {
      kind: "no_match",
      candidateId: selfReport.candidateId!,
      confidence: scores.confidence,
      probability: scores.probability ?? scores.confidence,
      matchReason: formatJevReason("ruled out candidate tickets", modelName, scores.confidence, scores.probability),
    };
  }

  const matchedReportId = keyToReportId.get(answer.choice);
  if (!matchedReportId) return null;

  const scores = extractScores(answer, answer.choice);
  if (!scores) return null;

  return {
    kind: "match",
    candidateId: selfReport.candidateId!,
    matchedReportId,
    confidence: scores.confidence,
    probability: scores.probability ?? scores.confidence,
    matchReason: formatJevReason("selected ticket", modelName, scores.confidence, scores.probability),
  };
}

export async function matchSelfReportsWithAI(
  selfReports: AISelfReportInput[],
  existingReports: AIReportInput[],
  debug = false,
  useAI = true,
): Promise<AIMatchResult[]> {
  const slots = expandSelfReportInputs(selfReports);
  const pairs = scoreSelfReportPairs(slots, existingReports);
  const results = assignDeterministicMatches(slots, pairs);
  const assigned = new Set(
    results.flatMap((result) => (result.autoLinkEligible && result.matchedReportId ? [result.matchedReportId] : [])),
  );
  const resolved = new Set(results.filter((result) => result.autoLinkEligible).map((result) => result.candidateId));
  if (!useAI || isTestModeEnabled() || resolved.size === slots.length) return results;

  const apiKey = getJevApiKey();
  if (!apiKey) {
    if (debug) console.info("[SelfReport] Using deterministic results because JEV_API_KEY / TYPESAFE_API_KEY is unset.");
    return results;
  }

  const requests = slots.flatMap((slot) => {
    if (resolved.has(slot.candidateId!)) return [];
    const reports = (pairs.get(slot.candidateId!) ?? [])
      .filter((pair) => pair.score >= 0.4 && !assigned.has(pair.report.reportId))
      .slice(0, 5)
      .map((pair) => pair.report);
    return reports.length ? [{ selfReport: slot, reports }] : [];
  });
  if (!requests.length) return results;

  const matchChoices: AIMatchChoice[] = [];
  const noMatches = new Map<string, AINoMatchChoice>();
  const concurrency = 4;
  const deadline = Date.now() + 45_000;
  let failed = false;

  for (let index = 0; index < requests.length && !failed; index += concurrency) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      console.info("[SelfReport] Jev time budget reached. Using deterministic results for remaining candidates.");
      break;
    }
    const batch = requests.slice(index, index + concurrency);
    const timeoutMs = Math.min(20_000, remainingMs);
    const settled = await Promise.allSettled(
      batch.map(({ selfReport, reports }) => queryJevForCandidate(selfReport, reports, apiKey, timeoutMs)),
    );
    for (const outcome of settled) {
      if (outcome.status === "fulfilled") {
        if (!outcome.value) continue;
        if (outcome.value.kind === "no_match") {
          noMatches.set(outcome.value.candidateId, outcome.value);
        } else {
          matchChoices.push(outcome.value);
        }
      } else {
        failed = true;
        const error = outcome.reason;
        console.warn("[SelfReport] Jev matching failed. Using deterministic results for remaining candidates.", {
          reason: error instanceof SyntaxError ? "Invalid JSON response" : error instanceof Error ? error.message : "Unknown error",
        });
      }
    }
  }

  const selected = new Map<string, AIMatchChoice>();
  for (const choice of matchChoices.sort((a, b) => b.confidence - a.confidence || b.probability - a.probability)) {
    if (selected.has(choice.candidateId) || assigned.has(choice.matchedReportId)) continue;
    selected.set(choice.candidateId, choice);
    assigned.add(choice.matchedReportId);
  }

  return results.map((result) => {
    const ruledOut = noMatches.get(result.candidateId);
    if (ruledOut) {
      return {
        candidateId: result.candidateId,
        messageId: result.messageId,
        matchedReportId: null,
        confidence: 0,
        autoLinkEligible: false,
        noMatchConfirmed: true,
        matchReason: `AI: ${ruledOut.matchReason}`,
        matcherUsed: "ai",
      };
    }
    const choice = selected.get(result.candidateId);
    if (!choice) return result;
    const pair = pairs.get(result.candidateId)?.find(({ report }) => report.reportId === choice.matchedReportId);
    if (!pair) return result;
    return {
      ...result,
      suggestedReportId: pair.report.reportId,
      confidence: choice.confidence,
      // AI ranks review suggestions. Only the server assignment can auto-link.
      autoLinkEligible: false,
      matchReason: `${result.matchReason}. Suggested ticket evidence: ${pair.reason}. AI: ${choice.matchReason}`,
      matcherUsed: "ai",
    };
  });
}

import type { AIMatchResult, AIReportInput, AISelfReportInput } from "./aiMatcher";
import { maximumWeightMatching } from "./maximumWeightMatching";
import { matchTrack } from "./raceMatcher";

export const MIN_MATCH_CONFIDENCE = 0.7;
const WEIGHT_SCALE = 10_000;
const AMBIGUITY_WEIGHT = 500;

export interface DriverIdentity {
  driverId?: string | null;
  discordId?: string | null;
  username?: string | null;
  carNumber?: number | null;
  name?: string | null;
}

export interface ScoredPair {
  selfReport: AISelfReportInput;
  report: AIReportInput;
  score: number;
  autoLinkEligible: boolean;
  reason: string;
}

export function normalizeUsername(value: string | null | undefined): string {
  return value?.trim().toLowerCase().replace(/^@|\.+$/g, "") ?? "";
}

export function normalizeDriverName(value: string | null | undefined): string {
  return value?.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim() ?? "";
}

export function isInitialLastNameMatch(a: string, b: string): boolean {
  if (!a || !b || a === b) return false;
  const aParts = a.split(" ");
  const bParts = b.split(" ");
  if (aParts.length < 2 || bParts.length < 2) return false;
  const aFirst = aParts[0];
  const bFirst = bParts[0];
  const aLast = aParts[aParts.length - 1];
  const bLast = bParts[bParts.length - 1];
  return aLast.length >= 3 && aLast === bLast &&
    aFirst[0] === bFirst[0] &&
    (aFirst.length === 1 || bFirst.length === 1);
}

function identityMatch(a: DriverIdentity, b: DriverIdentity): { strength: number; reason: string } {
  if ((a.driverId && b.driverId && a.driverId !== b.driverId) ||
      (a.discordId && b.discordId && a.discordId !== b.discordId)) {
    return { strength: -1, reason: "" };
  }
  if (a.driverId && a.driverId === b.driverId) return { strength: 1, reason: "driver ID" };
  if (a.discordId && a.discordId === b.discordId) return { strength: 1, reason: "Discord ID" };
  if (a.carNumber != null && a.carNumber === b.carNumber) return { strength: 1, reason: "car number" };

  const username = normalizeUsername(a.username);
  if (username && username === normalizeUsername(b.username)) return { strength: 1, reason: "Discord username" };
  const name = normalizeDriverName(a.name);
  const otherName = normalizeDriverName(b.name);
  if (name && name === otherName) return { strength: 1, reason: "name" };
  if (isInitialLastNameMatch(name, otherName)) return { strength: 0.9, reason: "name" };
  if (name.length >= 5 && otherName.length >= 5 &&
      (oneEditApart(name, otherName) || name.replace(/ /g, "") === otherName.replace(/ /g, ""))) {
    return { strength: 0.85, reason: "similar name" };
  }
  return { strength: 0, reason: "" };
}

function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  const index = [...a].findIndex((character, position) => character !== b[position]);
  if (index === -1) return true;
  if (a.length === b.length) return a.slice(index + 1) === b.slice(index + 1);
  return a.length > b.length ? a.slice(index + 1) === b.slice(index) : b.slice(index + 1) === a.slice(index);
}

function primary(value: AISelfReportInput | AIReportInput): DriverIdentity {
  return {
    driverId: value.reportingDriverId,
    discordId: value.reportingDiscordId,
    username: value.reportingUsername,
    carNumber: value.reportingDriverNumber,
    name: value.reportingDriverName,
  };
}

function other(value: AISelfReportInput | AIReportInput): DriverIdentity {
  return {
    driverId: value.reportedDriverId,
    discordId: value.reportedDiscordId,
    username: value.reportedUsername,
    carNumber: value.reportedDriverNumber,
    name: value.reportedDriverName,
  };
}

export function expandSelfReportInputs(inputs: AISelfReportInput[]): AISelfReportInput[] {
  return inputs.flatMap((input) => {
    if (input.candidateId) return [input];
    const { reportedDriverIds = [], reportedDiscordIds = [], reportedCarNumbers = [] } = input;
    const count = Math.max(reportedDriverIds.length, reportedDiscordIds.length, reportedCarNumbers.length, 1);
    return Array.from({ length: count }, (_, index) => ({
      ...input,
      candidateId: count === 1 ? input.messageId : `${input.messageId}:${index}`,
      reportedDriverId: reportedDriverIds[index] ?? (index === 0 ? input.reportedDriverId : undefined),
      reportedDiscordId: reportedDiscordIds[index] ?? (index === 0 ? input.reportedDiscordId : undefined),
      reportedDriverNumber: reportedCarNumbers[index] ?? (index === 0 ? input.reportedDriverNumber : null),
      reportedDriverName: index === 0 ? input.reportedDriverName : null,
      reportedUsername: index === 0 ? input.reportedUsername : undefined,
    }));
  });
}

function locationMatch(left: string | number, right: string | number, allowLast: boolean): number {
  const parse = (value: string | number) => {
    const label = String(value).trim();
    if (allowLast && /\blast\b|\bfinal\s+lap\b/i.test(label)) return ["last"] as const;
    const match = label.match(/^(?:(?:lap|turn|[lt])\s*#?\s*)?(\d+(?:\s*\/\s*\d+)*)\b/i);
    return match ? match[1].split("/").map(Number) : [];
  };
  const a = parse(left);
  const b = parse(right);
  if (!a.length || !b.length) return 0;
  if (a.some((value) => b.some((otherValue) => value === otherValue))) return 1;
  if (a.some((value) => b.some((otherValue) =>
    typeof value === "number" && typeof otherValue === "number" && Math.abs(value - otherValue) === 1,
  ))) return 0.5;
  return a.every((value) => typeof value === "number") && b.every((value) => typeof value === "number") ? -1 : 0;
}

const GENERIC_INCIDENT_WORDS = new Set([
  "after", "again", "another", "before", "behind", "being", "car", "cars", "contact", "corner", "crash",
  "driver", "drivers", "during", "front", "going", "incident", "into", "race", "racing", "report", "their",
  "there", "they", "this", "turn", "were", "when", "where", "while", "with",
]);

function hasDescriptionOverlap(a: string, b: string): boolean {
  const keywords = (description: string) => new Set(normalizeDriverName(description).split(" ").filter(
    (word) => word.length >= 4 && /\p{L}/u.test(word) && !GENERIC_INCIDENT_WORDS.has(word),
  ));
  const left = keywords(a);
  const right = keywords(b);
  const overlap = [...left].filter((word) => right.has(word)).length;
  return overlap >= 2 && overlap / Math.min(left.size, right.size) >= 0.4;
}

function affectedMentionedInDescription(
  affected: DriverIdentity,
  description: string,
  atFaultCarNumber?: number | null,
): { matched: boolean; reason: string } {
  if (!description.trim()) return { matched: false, reason: "" };
  if (affected.carNumber != null && affected.carNumber !== atFaultCarNumber) {
    const num = String(affected.carNumber);
    const carPattern = new RegExp(`(?:^|[^a-z0-9])(?:(?:car|no\\.?|number)\\s*#?\\s*|#)${num}(?!\\d)`, "i");
    if (carPattern.test(description)) {
      return { matched: true, reason: `car #${num}` };
    }
  }
  const normalizedDescription = ` ${normalizeDriverName(description)} `;
  const normalizedName = normalizeDriverName(affected.name);
  if (normalizedName) {
    if (normalizedName.length >= 4 && normalizedDescription.includes(` ${normalizedName} `)) {
      return { matched: true, reason: "name" };
    }
    const parts = normalizedName.split(" ");
    const lastName = parts.length > 1 ? parts[parts.length - 1] : "";
    if (lastName.length >= 4 && normalizedDescription.includes(` ${lastName} `)) {
      return { matched: true, reason: "name" };
    }
  }
  return { matched: false, reason: "" };
}

export function scoreSelfReportPair(selfReport: AISelfReportInput, report: AIReportInput): ScoredPair | null {
  if (report.alreadyLinked ||
      (selfReport.raceNumber !== null && selfReport.raceNumber !== report.raceNumber) ||
      (selfReport.raceId && report.raceId && selfReport.raceId !== report.raceId) ||
      (selfReport.eventId && report.eventId && selfReport.eventId !== report.eventId) ||
      (selfReport.seriesId && report.seriesId && selfReport.seriesId !== report.seriesId)) return null;

  if ((!selfReport.eventId || !report.eventId) && selfReport.trackName && report.trackName &&
      !matchTrack(selfReport.trackName, report.trackName)) return null;

  const atFaultIdentity = primary(selfReport);
  const affectedIdentity = other(selfReport);
  const atFault = identityMatch(atFaultIdentity, other(report));
  const affected = report.isStewardReported ? null : identityMatch(affectedIdentity, primary(report));
  if (atFault.strength < 0 || (affected && affected.strength < 0)) return null;

  const staffDescriptionAffected = report.isStewardReported
    ? affectedMentionedInDescription(affectedIdentity, report.description, atFaultIdentity.carNumber)
    : { matched: false, reason: "" };
  const lap = locationMatch(selfReport.lap, report.lap, true);
  const turn = locationMatch(selfReport.turn, report.turn, false);
  const descriptionMatches = hasDescriptionOverlap(selfReport.description, report.description);
  const locationConflict = lap < 0 || turn < 0;
  const identityConfirmed = !!selfReport.reportingDriverId && selfReport.reportingDriverId === report.reportedDriverId;
  const sessionConfirmed = !!selfReport.eventId && selfReport.eventId === report.eventId &&
    selfReport.raceNumber !== null && selfReport.raceMatchEligible !== false;
  const corroborated = lap > 0 || turn > 0 || descriptionMatches || staffDescriptionAffected.matched;
  const reasons = [selfReport.raceNumber === null ? "session requires confirmation" : `Race ${selfReport.raceNumber}`];
  if (atFault.strength > 0) reasons.unshift(`at-fault driver (${atFault.reason})`);
  if (affected?.strength) reasons.push(`affected driver (${affected.reason})`);
  if (report.isStewardReported) reasons.push("staff-filed ticket");
  if (staffDescriptionAffected.matched) reasons.push(`involved party in description (${staffDescriptionAffected.reason})`);
  if (lap) reasons.push(lap < 0 ? "conflicting laps" : lap === 1 ? "same lap" : "lap differs by one");
  if (turn) reasons.push(turn < 0 ? "conflicting turns" : turn === 1 ? "same turn" : "adjacent turn");
  if (descriptionMatches) reasons.push("matching description details");
  if (!identityConfirmed) reasons.push("at-fault identity requires confirmation");
  if (!corroborated) reasons.push("incident details require confirmation");

  const affectedScore = report.isStewardReported
    ? (staffDescriptionAffected.matched ? 0.25 : 0.15)
    : 0.25 * (affected?.strength ?? 0);
  const score = 0.45 * atFault.strength + affectedScore
    + (selfReport.raceNumber === null ? 0 : 0.1) + 0.1 * lap + 0.1 * turn + (descriptionMatches ? 0.1 : 0);
  return {
    selfReport,
    report,
    score: Math.min(atFault.strength > 0 ? 1 : 0.49, Math.round(score * WEIGHT_SCALE) / WEIGHT_SCALE),
    autoLinkEligible: identityConfirmed && sessionConfirmed && corroborated && !locationConflict,
    reason: reasons.join(", "),
  };
}

export function scoreSelfReportPairs(
  slots: AISelfReportInput[],
  reports: AIReportInput[],
): Map<string, ScoredPair[]> {
  return new Map(slots.map((slot) => [
    slot.candidateId!,
    reports.flatMap((report) => {
      const pair = scoreSelfReportPair(slot, report);
      return pair ? [pair] : [];
    }).sort((a, b) => b.score - a.score || a.report.reportId.localeCompare(b.report.reportId)),
  ]));
}

export function assignDeterministicMatches(
  slots: AISelfReportInput[],
  pairsBySlot: Map<string, ScoredPair[]>,
): AIMatchResult[] {
  const eligible = new Map<string, ScoredPair[]>();
  const byTicket = new Map<string, ScoredPair[]>();
  const weight = (pair: ScoredPair) => Math.round(pair.score * WEIGHT_SCALE);
  for (const [candidateId, pairs] of pairsBySlot) {
    const edges = pairs.filter((pair) => pair.autoLinkEligible && pair.score >= MIN_MATCH_CONFIDENCE);
    eligible.set(candidateId, edges);
    for (const pair of edges) {
      const id = pair.report.reportId;
      if (!byTicket.has(id)) byTicket.set(id, []);
      byTicket.get(id)!.push(pair);
    }
  }

  const ambiguous = new Set<string>();
  for (const competitors of byTicket.values()) {
    competitors.sort((a, b) => b.score - a.score);
    for (let index = 1; index < competitors.length; index++) {
      const previous = competitors[index - 1];
      const current = competitors[index];
      if (weight(previous) - weight(current) <= AMBIGUITY_WEIGHT) {
        ambiguous.add(previous.selfReport.candidateId!);
        ambiguous.add(current.selfReport.candidateId!);
      }
    }
  }

  const assignments = new Map<string, ScoredPair>();
  const visited = new Set<string>();
  for (const [id, edges] of eligible) {
    if (!edges.length || visited.has(id)) continue;
    const candidates = [id];
    const tickets = new Set<string>();
    visited.add(id);
    for (const candidate of candidates) {
      for (const { report } of eligible.get(candidate)!) {
        if (tickets.has(report.reportId)) continue;
        tickets.add(report.reportId);
        for (const pair of byTicket.get(report.reportId)!) {
          const competitor = pair.selfReport.candidateId!;
          if (visited.has(competitor)) continue;
          visited.add(competitor);
          candidates.push(competitor);
        }
      }
    }

    const ticketColumns = new Map([...tickets].map((ticket, index) => [ticket, index]));
    const matrix = candidates.map(() => Array<number>(tickets.size + candidates.length).fill(0));
    const componentPairs = candidates.map((candidate, row) => {
      const pairs = new Map<number, ScoredPair>();
      for (const pair of eligible.get(candidate)!) {
        const column = ticketColumns.get(pair.report.reportId)!;
        matrix[row][column] = weight(pair);
        pairs.set(column, pair);
      }
      return pairs;
    });
    const best = maximumWeightMatching(matrix);
    const total = (assignment: number[]) => assignment.reduce((sum, column, row) => sum + matrix[row][column], 0);
    const bestWeight = total(best);

    for (const [row, candidate] of candidates.entries()) {
      const column = best[row];
      const match = componentPairs[row].get(column);
      if (match) assignments.set(candidate, match);
      if (ambiguous.has(candidate) || (candidates.length === 1 && tickets.size === 1)) continue;

      // Each candidate needs its own counterfactual. A single runner-up can
      // hide another candidate's near-optimal alternative in this component.
      if (match) {
        const original = matrix[row][column];
        matrix[row][column] = 0;
        if (bestWeight - total(maximumWeightMatching(matrix)) <= AMBIGUITY_WEIGHT) ambiguous.add(candidate);
        matrix[row][column] = original;
      } else {
        // Assigning this row can displace at most one current edge, so this
        // bonus forces a real assignment. Remove the bonus from the result.
        const bonus = WEIGHT_SCALE + 1;
        for (const alternative of componentPairs[row].keys()) matrix[row][alternative] += bonus;
        if (bestWeight - (total(maximumWeightMatching(matrix)) - bonus) <= AMBIGUITY_WEIGHT) ambiguous.add(candidate);
        for (const alternative of componentPairs[row].keys()) matrix[row][alternative] -= bonus;
      }
    }
  }

  const claimed = new Set([...assignments].flatMap(([id, pair]) => ambiguous.has(id) ? [] : [pair.report.reportId]));
  return slots.map((slot) => {
    const id = slot.candidateId!;
    const match = assignments.get(id);
    const best = match ?? pairsBySlot.get(id)?.find((pair) => !claimed.has(pair.report.reportId));
    const isAmbiguous = ambiguous.has(id);
    return {
      candidateId: id,
      messageId: slot.messageId,
      matchedReportId: match && !isAmbiguous ? match.report.reportId : null,
      ...(best && best.score >= 0.4 && (!match || isAmbiguous)
        ? { suggestedReportId: best.report.reportId } : {}),
      confidence: best?.score ?? 0,
      autoLinkEligible: !!match && !isAmbiguous,
      matchReason: isAmbiguous ? `Competing assignments require review${best ? `: ${best.reason}` : ""}` :
        best?.reason ?? "No ticket has enough matching evidence",
      matcherUsed: "deterministic",
    };
  });
}

export function matchSelfReportsDeterministic(
  selfReports: AISelfReportInput[],
  existingReports: AIReportInput[],
  _debug = false,
): AIMatchResult[] {
  const slots = expandSelfReportInputs(selfReports);
  return assignDeterministicMatches(slots, scoreSelfReportPairs(slots, existingReports));
}

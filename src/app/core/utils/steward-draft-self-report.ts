import type { AIReportInput, AISelfReportInput } from "@convex/lib/aiMatcher";
import { scoreSelfReportPair } from "@convex/lib/deterministicMatcher";
import type { SelfReportLinkCandidate } from "@convex/lib/selfReportAnalysis";

export interface StewardDraftIncident {
  seriesId: string;
  eventId: string;
  trackName: string;
  raceId: string;
  raceNumber: number | null;
  reportedDriverId: string;
  reportedDriverName: string | null;
  reportedDriverNumber: number | null;
  lap: string;
  turn: string;
  description: string;
}

export interface DraftSelfReportMatch {
  candidate: SelfReportLinkCandidate;
  score: number;
  autoLinkEligible: boolean;
  reason: string;
}

const MIN_DRAFT_MATCH_SCORE = 0.45;

export function matchDraftIncidentSelfReports(
  candidates: readonly SelfReportLinkCandidate[],
  draft: StewardDraftIncident,
): DraftSelfReportMatch[] {
  if (!draft.eventId || !draft.reportedDriverId) return [];

  const bestByMessage = new Map<string, DraftSelfReportMatch>();
  for (const candidate of candidates) {
    if (candidate.linked) continue;
    if (candidate.reportingDriver.driverId && candidate.reportingDriver.driverId !== draft.reportedDriverId) {
      continue;
    }

    const candidateRaceNumber = candidate.raceMatch?.raceNumber ?? candidate.parsed.raceInfo.raceNumber;
    const sessionSelected = draft.raceNumber !== null;
    const slot: AISelfReportInput = {
      candidateId: candidate.candidateId,
      messageId: candidate.messageId,
      messageUrl: candidate.messageUrl,
      reportingDriverId: candidate.reportingDriver.driverId,
      reportingDriverName: candidate.reportingDriver.name,
      reportingDriverNumber: candidate.reportingDriver.carNumber ?? null,
      reportedDriverId: candidate.reportedDriver.driverId,
      reportedDriverName: candidate.reportedDriver.name,
      reportedDriverNumber: candidate.reportedDriver.carNumber ?? null,
      seriesId: draft.seriesId || undefined,
      eventId: candidate.raceMatch?.eventId ?? draft.eventId,
      trackName: candidate.raceMatch?.trackName || candidate.parsed.raceInfo.track || draft.trackName,
      raceId: sessionSelected ? (candidate.raceMatch?.raceId ?? undefined) : undefined,
      raceNumber: sessionSelected ? candidateRaceNumber : null,
      raceMatchEligible: candidate.raceMatch?.autoLinkEligible ?? false,
      lap: candidate.parsed.lap,
      turn: candidate.parsed.turn,
      description: candidate.displayDescription ?? candidate.parsed.description,
    };
    const draftReport: AIReportInput = {
      reportId: "draft",
      status: "pending",
      isStewardReported: true,
      reportingDriverId: null,
      reportingDriverName: null,
      reportingDriverNumber: null,
      reportedDriverId: draft.reportedDriverId,
      reportedDriverName: draft.reportedDriverName,
      reportedDriverNumber: draft.reportedDriverNumber,
      seriesId: draft.seriesId || undefined,
      eventId: draft.eventId,
      trackName: draft.trackName,
      raceId: sessionSelected ? (draft.raceId || undefined) : undefined,
      raceNumber: draft.raceNumber ?? candidateRaceNumber ?? 0,
      lap: draft.lap.trim(),
      turn: draft.turn.trim(),
      description: draft.description,
    };

    const pair = scoreSelfReportPair(slot, draftReport);
    if (!pair || pair.score < MIN_DRAFT_MATCH_SCORE) continue;

    const match: DraftSelfReportMatch = {
      candidate,
      score: pair.score,
      autoLinkEligible: sessionSelected && pair.autoLinkEligible,
      reason: pair.reason,
    };
    const existing = bestByMessage.get(candidate.messageId);
    if (!existing || match.score > existing.score) {
      bestByMessage.set(candidate.messageId, match);
    }
  }

  return [...bestByMessage.values()].sort(
    (a, b) => b.score - a.score || a.candidate.messageId.localeCompare(b.candidate.messageId),
  );
}

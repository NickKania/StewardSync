import { AISelfReportInput, AIReportInput, AIMatchResult } from "./aiMatcher";

export function matchSelfReportsDeterministic(
  selfReports: AISelfReportInput[],
  existingReports: AIReportInput[],
  debug: boolean = false
): AIMatchResult[] {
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

  const results: AIMatchResult[] = [];
  const usedReportIds = new Set<string>();

  for (const sr of selfReports) {
    const scores: Array<{
      report: AIReportInput;
      score: number;
      reasons: string[];
    }> = [];

    for (const report of existingReports) {
      if (usedReportIds.has(report.reportId)) continue;

      const scoreResult = calculateMatchScore(sr, report);
      if (scoreResult.score > 0) {
        scores.push({
          report,
          score: scoreResult.score,
          reasons: scoreResult.reasons,
        });
      }
    }

    scores.sort((a, b) => b.score - a.score);

    const best = scores[0];
    if (best && best.score >= 0.7) {
      usedReportIds.add(best.report.reportId);
      results.push({
        messageId: sr.messageId,
        matchedReportId: best.report.reportId,
        confidence: best.score,
        matchReason: best.reasons.join(", "),
      });
    } else {
      results.push({
        messageId: sr.messageId,
        matchedReportId: null,
        confidence: best?.score ?? 0,
        matchReason: best
          ? `Best match: ${Math.round(best.score * 100)}%`
          : "No match found",
      });
    }
  }

  return results;
}

function calculateMatchScore(
  sr: AISelfReportInput,
  report: AIReportInput
): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;

  const reportedDriverMatch = sr.reportedDriverName && report.reportedDriverName &&
    normalizeName(sr.reportedDriverName) === normalizeName(report.reportedDriverName);

  if (reportedDriverMatch) {
    score += 0.40;
    reasons.push("driver");
  }

  const reportingDriverMatch = sr.reportingDriverName && report.reportingDriverName &&
    normalizeName(sr.reportingDriverName) === normalizeName(report.reportingDriverName);

  if (reportingDriverMatch) {
    score += 0.15;
    reasons.push("reporter");
  }

  const selfReportFlipMatch = sr.reportingDriverName && report.reportedDriverName &&
    normalizeName(sr.reportingDriverName) === normalizeName(report.reportedDriverName);

  if (selfReportFlipMatch) {
    score += 0.35;
    reasons.push("self-report");
  }

  if (sr.raceNumber === report.raceNumber) {
    score += 0.15;
    reasons.push(`R${sr.raceNumber}`);
  }

  const lapMatch = normalizeNumber(sr.lap) === normalizeNumber(report.lap);
  if (lapMatch && sr.lap && report.lap) {
    score += 0.10;
    reasons.push(`L${sr.lap}`);
  }

  const turnMatch = normalizeNumber(sr.turn) === normalizeNumber(report.turn);
  if (turnMatch && sr.turn && report.turn) {
    score += 0.15;
    reasons.push(`T${sr.turn}`);
  }

  return { score: Math.min(score, 1.0), reasons };
}

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizeNumber(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value).toLowerCase().trim();
  if (str === "unknown" || str === "n/a" || str === "") return "";
  return str;
}

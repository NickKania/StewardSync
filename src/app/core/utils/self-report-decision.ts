interface Incident {
  reportedDriverId: string;
  incidentChangedAt?: number;
}

interface ReviewDecision {
  assessedReportedDriverId?: string;
  selfReportAssessedAt?: number;
  createdAt?: number;
  isSelfReport?: boolean;
}

export function currentSelfReportDecision(review: ReviewDecision | null | undefined, incident: Incident) {
  if (!review ||
      (review.assessedReportedDriverId !== undefined && review.assessedReportedDriverId !== incident.reportedDriverId) ||
      (incident.incidentChangedAt !== undefined &&
        (review.selfReportAssessedAt ?? review.createdAt ?? 0) < incident.incidentChangedAt)) {
    return undefined;
  }
  return review.isSelfReport;
}

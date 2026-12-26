import type { Doc } from "../_generated/dataModel";
import { compareAndBuildChanges } from "./audit";

export function clearSelfReportEvidence(report: Doc<"reports">) {
  return {
    isSelfReport: report.selfReportPriorIsSelfReport ?? false,
    selfReportMessageId: undefined,
    selfReportMessageUrl: undefined,
    selfReportParsedAt: undefined,
    selfReportMatchConfidence: undefined,
    selfReportMatchReason: undefined,
    selfReportSnippet: undefined,
    selfReportCandidateId: undefined,
    selfReportPriorIsSelfReport: undefined,
  };
}

export function hasLinkedSelfReport(report: Doc<"reports">) {
  return !!(report.selfReportMessageId || report.selfReportMessageUrl);
}

export function publicReport(report: Doc<"reports">) {
  const {
    selfReportMessageId, selfReportMessageUrl, selfReportParsedAt, selfReportMatchConfidence,
    selfReportMatchReason, selfReportSnippet, selfReportCandidateId, selfReportPriorIsSelfReport,
    ...rest
  } = report;
  return rest;
}

export function isPrivateReportHistoryField(tableName: string, fieldName: string) {
  return tableName === "reports" && fieldName.startsWith("selfReport") && fieldName !== "selfReportLinked";
}

export function selfReportLinkChanges(report: Doc<"reports">, linked: boolean, isSelfReport: boolean) {
  return [
    ...compareAndBuildChanges(report, { isSelfReport }, ["isSelfReport"]),
    { fieldName: "selfReportLinked", fromValue: hasLinkedSelfReport(report), toValue: linked },
  ];
}

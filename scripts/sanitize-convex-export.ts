import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const INTERNAL_FIELDS = new Set(["_id", "_creationTime"]);
const EXCLUDED_TABLES = new Set([
  "userSessions",
  "agentTokens",
  "agentAccessSettings",
  "testModeSessions",
  "testModeOwnership",
]);
const ROOT_TABLES = new Set([
  "roles", "users", "steamUserMappings", "driverClasses", "drivers", "series",
  "penalties", "events", "races", "changeHistory", "seriesPenalties",
  "seriesPenaltyThresholds", "driverSeriesPenalties", "raceBanReviews", "reports", "reviews",
]);

// Keep this list explicit. A schema change must update this sanitizer before a
// production snapshot can be copied to a development deployment.
const TABLE_FIELDS: Record<string, Set<string>> = {
  roles: new Set(["name", "displayName"]),
  users: new Set(["name", "avatarUrl", "roleId", "discordId", "discordUsername", "officialName", "note", "createdAt"]),
  steamUserMappings: new Set(["steamId", "userId", "isBanned", "note", "createdAt"]),
  driverClasses: new Set(["seriesId", "className", "displayName", "createdAt"]),
  drivers: new Set(["driverNumber", "driverName", "officialName", "username", "externalId", "driverClassId", "steamId", "championshipId", "userId", "accumulatedLicensePoints", "isActive", "note", "createdAt"]),
  series: new Set(["name", "description", "simgridLink", "reportingOpenTime", "reportingCloseDuration", "isReportingLocked", "requireVideoEvidence", "isActive", "seriesPenaltyNotes", "scheduledImportTime", "scheduledImportDays", "scheduledImportJobId", "scheduledImportVersion", "isScheduledImportActive", "createdAt"]),
  penalties: new Set(["seriesId", "name", "timePenalty", "selfReportReduction", "timePenaltyLap1", "licensePoints", "selfReportLicensePointReduction", "allowNoDriverAtFault", "createdAt"]),
  events: new Set(["seriesId", "eventNumber", "trackName", "eventDate", "createdAt"]),
  races: new Set(["eventId", "raceNumber", "sessionName", "createdAt"]),
  changeHistory: new Set(["tableName", "documentId", "fieldName", "fromValue", "toValue", "changedByUserId", "source", "changedAt"]),
  seriesPenalties: new Set(["seriesId", "penaltyName", "penaltyDescription", "createdAt"]),
  seriesPenaltyThresholds: new Set(["seriesPenaltyId", "threshold", "driverClassIds", "requiresReview", "createdAt"]),
  driverSeriesPenalties: new Set(["driverId", "seriesId", "seriesPenaltyId", "seriesPenaltyThresholdId", "isServed", "requiresReview", "raceBanReviewId", "pointsAtAssignment", "assignedAt", "servedAt", "servedBy"]),
  raceBanReviews: new Set(["driverSeriesPenaltyId", "driverId", "userId", "seriesId", "seriesPenaltyId", "seriesPenaltyThresholdId", "status", "availabilityWindows", "selectedMeetingStartAt", "selectedMeetingEndAt", "scheduledBy", "scheduledAt", "meetingThreadId", "meetingReminderJobId", "meetingReminderSentAt", "meetingReminderError", "completedBy", "completedAt", "manuallyCompleted", "notificationSentAt", "notificationError", "notes", "notesUpdatedAt", "notesUpdatedBy", "createdAt", "updatedAt"]),
  reports: new Set(["reportDate", "reportingDriverId", "reportingUserId", "reportedDriverId", "eventId", "raceId", "lap", "turn", "description", "status", "isFinalized", "finalDecision", "appliedPenalty", "atFaultDriverId", "isNoDriverAtFault", "officialNotes", "finalizedBy", "finalizedAt", "editedBy", "editedAt", "isSelfReport", "isStewardReported", "isEdited", "videoLink", "videoTimestamp", "reportId", "selfReportMessageId", "selfReportMessageUrl", "selfReportParsedAt", "selfReportMatchConfidence", "selfReportMatchReason", "selfReportSnippet", "selfReportCandidateId", "selfReportPriorIsSelfReport", "incidentChangedAt", "createdAt", "updatedAt"]),
  reviews: new Set(["reviewDate", "userId", "reportId", "incidentDescription", "reviewNotes", "candidateForStandardization", "recommendedPenalty", "atFaultDriverId", "assessedReportedDriverId", "isNoDriverAtFault", "videoTimestamp", "linkedReviewId", "isSelfReport", "selfReportAssessedAt", "isAdjusted", "adjustedReason", "createdAt", "updatedAt"]),
};

const COMPONENT_TABLE_FIELDS: Record<string, Set<string>> = {
  "_components/shardedCounter/counters": new Set(["name", "value", "shard"]),
};
const TABLE_METADATA_FIELDS = new Set(["name", "id"]);

function fail(message: string): never {
  throw new Error(`Refusing to sanitize Convex export: ${message}`);
}

function assertObject(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${context} is not a JSON object`);
  return value as Record<string, unknown>;
}

function assertKnownFields(tableKey: string, document: Record<string, unknown>, line: number): void {
  const known = TABLE_FIELDS[tableKey] ?? COMPONENT_TABLE_FIELDS[tableKey];
  if (!known) fail(`unknown table ${tableKey}`);
  for (const key of Object.keys(document)) {
    if (!INTERNAL_FIELDS.has(key) && !known.has(key)) fail(`unknown field ${tableKey}.${key} on line ${line}`);
  }
  for (const key of INTERNAL_FIELDS) {
    if (!(key in document)) fail(`document ${tableKey}:${line} is missing ${key}`);
  }
}

function scrub(document: Record<string, unknown>, tableKey: string, ordinal: number): Record<string, unknown> {
  const output = { ...document };
  // The target generates its own creation times. Convex IDs preserve relationships.
  delete output._creationTime;
  const remove = (...fields: string[]) => fields.forEach(field => delete output[field]);
  const fakeName = (prefix: string) => `[DEV ${prefix} ${ordinal}]`;

  if (tableKey === "_components/shardedCounter/counters") {
    if (document.name !== "reportId") fail("unknown counter");
    return output;
  }
  switch (tableKey) {
    case "users":
      output.name = fakeName("USER");
      remove("avatarUrl", "discordId", "discordUsername", "officialName", "note");
      break;
    case "steamUserMappings":
      output.steamId = `dev-steam-${ordinal}`;
      output.isBanned = false;
      remove("note");
      break;
    case "drivers":
      output.driverName = fakeName("DRIVER");
      remove("officialName", "username", "externalId", "steamId", "note");
      break;
    case "series":
      remove("description", "simgridLink", "seriesPenaltyNotes", "scheduledImportJobId");
      break;
    case "changeHistory":
      remove("fromValue", "toValue", "changedByUserId");
      break;
    case "seriesPenalties":
      remove("penaltyDescription");
      break;
    case "raceBanReviews":
      output.availabilityWindows = [];
      remove("userId", "selectedMeetingStartAt", "selectedMeetingEndAt", "scheduledBy", "scheduledAt", "meetingThreadId", "meetingReminderJobId", "meetingReminderSentAt", "meetingReminderError", "completedBy", "completedAt", "notificationSentAt", "notificationError", "notes", "notesUpdatedAt", "notesUpdatedBy");
      break;
    case "driverSeriesPenalties":
      remove("servedBy");
      break;
    case "reports":
      output.lap = "[DEV LAP]";
      output.turn = "[DEV TURN]";
      output.description = "[DEV SANITIZED INCIDENT DESCRIPTION]";
      remove("reportingUserId", "finalDecision", "appliedPenalty", "officialNotes", "finalizedBy", "finalizedAt", "editedBy", "editedAt", "videoLink", "videoTimestamp", "selfReportMessageId", "selfReportMessageUrl", "selfReportParsedAt", "selfReportMatchConfidence", "selfReportMatchReason", "selfReportSnippet", "selfReportCandidateId", "selfReportPriorIsSelfReport", "incidentChangedAt");
      break;
    case "reviews":
      output.incidentDescription = "[DEV SANITIZED INCIDENT DESCRIPTION]";
      output.reviewNotes = "[DEV SANITIZED REVIEW NOTES]";
      remove("recommendedPenalty", "videoTimestamp", "adjustedReason", "selfReportAssessedAt");
      break;
  }
  return output;
}

type TableEntry = { key: string; source: string; destination: string };

async function sanitizeTable(entry: TableEntry): Promise<number> {
  const input = await readFile(entry.source, "utf8");
  const lines = input.split(/\r?\n/);
  const output: string[] = [];
  let ordinal = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      fail(`${entry.key}/documents.jsonl line ${index + 1} is invalid JSON`);
    }
    const document = assertObject(parsed, `${entry.key}/documents.jsonl line ${index + 1}`);
    assertKnownFields(entry.key, document, index + 1);
    output.push(JSON.stringify(scrub(document, entry.key, ++ordinal)));
  }
  await mkdir(entry.destination, { recursive: true });
  await writeFile(join(entry.destination, "documents.jsonl"), output.length ? `${output.join("\n")}\n` : "", "utf8");
  // A modern generated schema containing "uniform" is valid and avoids
  // copying shape details or legacy schema text from production.
  await writeFile(join(entry.destination, "generated_schema.jsonl"), '"uniform"\n', "utf8");
  return ordinal;
}

async function collectEntries(sourceDir: string, destinationDir: string): Promise<TableEntry[]> {
  const entries: TableEntry[] = [];
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const absolute = join(current, entry.name);
      const rel = relative(sourceDir, absolute).split(sep).join("/");
      if (entry.isSymbolicLink()) fail("unexpected symbolic link");
      if (entry.isDirectory()) {
        if (rel === "_storage" || rel.startsWith("_storage/")) continue;
        const topLevel = rel.split("/")[0];
        if (partsForPath(rel).length === 1 && topLevel !== "_tables" && topLevel !== "_components" && !ROOT_TABLES.has(topLevel) && !EXCLUDED_TABLES.has(topLevel)) {
          fail(`unknown export directory ${rel}`);
        }
        if (topLevel === "_components" && rel !== "_components" && !rel.startsWith("_components/shardedCounter")) {
          fail(`unknown component export path ${rel}`);
        }
        await walk(absolute);
        continue;
      }
      if (rel === "README.md" || rel === "generated_schema.jsonl") continue;
      if (rel.startsWith("_storage/")) continue;
      if (entry.name === "generated_schema.jsonl") continue;
      if (entry.name !== "documents.jsonl") fail(`unknown export file ${rel}`);
      const parts = rel.split("/");
      if (parts.length === 2 && ROOT_TABLES.has(parts[0])) {
        if (EXCLUDED_TABLES.has(parts[0])) continue;
        entries.push({ key: parts[0], source: absolute, destination: join(destinationDir, parts[0]) });
        continue;
      }
      if (parts.length === 2 && EXCLUDED_TABLES.has(parts[0])) continue;
      if (rel === "_tables/documents.jsonl" || (parts[0] === "_components" && parts.at(-2) === "_tables" && entry.name === "documents.jsonl")) continue;
      if (rel === "_components/shardedCounter/counters/documents.jsonl") {
        entries.push({ key: "_components/shardedCounter/counters", source: absolute, destination: join(destinationDir, ...parts.slice(0, -1)) });
        continue;
      }
      fail(`unknown export table path ${rel}`);
    }
  }
  await walk(sourceDir);
  return entries;
}

function partsForPath(path: string): string[] {
  return path.split("/").filter(Boolean);
}

async function sanitizeTableMetadata(sourceDir: string, destinationDir: string, included: Set<string>): Promise<void> {
  const source = join(sourceDir, "_tables", "documents.jsonl");
  try {
    const input = await readFile(source, "utf8");
    const output: string[] = [];
    for (const [index, line] of input.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      const document = assertObject(JSON.parse(line), `_tables/documents.jsonl line ${index + 1}`);
      for (const key of Object.keys(document)) {
        if (!INTERNAL_FIELDS.has(key) && !TABLE_METADATA_FIELDS.has(key)) fail(`unknown field _tables.${key} on line ${index + 1}`);
      }
      if (typeof document.name !== "string" || !included.has(document.name)) continue;
      if (!Number.isSafeInteger(document.id)) fail(`invalid _tables metadata on line ${index + 1}`);
      output.push(JSON.stringify({ name: document.name, id: document.id }));
    }
    const target = join(destinationDir, "_tables");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "documents.jsonl"), output.length ? `${output.join("\n")}\n` : "", "utf8");

  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export async function sanitizeConvexExport(sourceDir: string, destinationDir: string): Promise<void> {
  const entries = await collectEntries(sourceDir, destinationDir);
  if (entries.length === 0) fail("export contains no supported document tables");
  await mkdir(destinationDir, { recursive: true });
  const included = new Set(entries.filter(entry => !entry.key.startsWith("_components/")).map(entry => entry.key));
  for (const entry of entries) await sanitizeTable(entry);
  await sanitizeTableMetadata(sourceDir, destinationDir, included);
  if (entries.some(entry => entry.key === "_components/shardedCounter/counters")) {
    await sanitizeTableMetadata(join(sourceDir, "_components/shardedCounter"),
      join(destinationDir, "_components/shardedCounter"), new Set(["counters"]));
  }
}

function argument(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (!value || value.startsWith("--")) fail(`missing ${name} value`);
  return value;
}

if (process.argv[1]?.endsWith("/sanitize-convex-export.ts")) {
  await sanitizeConvexExport(argument("--input"), argument("--output"));
}

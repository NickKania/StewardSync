import type { Doc, Id } from "../_generated/dataModel";
import type { DiscordMessage } from "../selfReportDiscord";
import { matchSelfReportsWithAI, type AIMatchResult, type AIReportInput, type AISelfReportInput } from "./aiMatcher";
import { isInitialLastNameMatch, matchSelfReportsDeterministic, normalizeDriverName, normalizeUsername, type DriverIdentity } from "./deterministicMatcher";
import { getDiscordMessageId } from "./discordMessage";
import { matchRace, normalizeTrackName, type EventWithRaces, type RaceMatchResult } from "./raceMatcher";
import { parseSelfReportMessages, testPatterns, type ParsedDriver, type ParsedSelfReport } from "./selfReportParser";
import type { SelfReportDateRange } from "./selfReportWindow";

interface CandidateDriver {
  driverId?: Id<"drivers">;
  name: string;
  carNumber?: number;
}

export interface ChatHistoryMessage {
  messageId: string;
  messageUrl: string;
  authorId: string;
  authorName: string;
  timestamp: number;
  content: string;
}

export interface ReportedUserChatHistory {
  reportId: Id<"reports">;
  ticketNumber: number | null;
  reportedDriverName: string;
  reportedDriverNumber?: number;
  messages: ChatHistoryMessage[];
}

export interface CandidateTicket {
  expectedReportedDriverId: Id<"drivers">;
  expectedEventId: Id<"events">;
  expectedRaceId: Id<"races">;
  reportId: Id<"reports">;
  ticketNumber: number | null;
  raceNumber: number;
  isFinalized: boolean;
}

export interface SelfReportLinkCandidate {
  candidateId: string;
  messageId: string;
  messageUrl: string;
  parsed: ParsedSelfReport;
  displayDescription?: string;
  raceMatch: RaceMatchResult | null;
  reportingDriver: CandidateDriver;
  reportedDriver: CandidateDriver;
  match: AIMatchResult | null;
  ticket: CandidateTicket | null;
  linked: boolean;
  warnings: string[];
  reportedUserChatHistory?: ChatHistoryMessage[];
}

export interface LinkingResult {
  totalMessages: number;
  truncated: boolean;
  selfReportMessages: number;
  candidates: SelfReportLinkCandidate[];
  reportedUserChatHistories: ReportedUserChatHistory[];
  linked: Array<{ messageId: string; reportId: Id<"reports"> }>;
  skipped: Array<{ messageId: string; reason: string }>;
  matcherUsed: "deterministic" | "ai";
  fetchedChannelBatch?: FetchedChannelBatch;
}

export interface FetchedChannelBatch extends SelfReportDateRange {
  messages: DiscordMessage[];
  truncated: boolean;
}

export interface EventReport extends AIReportInput, CandidateTicket {
  reportId: Id<"reports">;
  selfReportMessageId?: string;
  selfReportCandidateId?: string;
  selfReportMatchConfidence?: number;
  selfReportMatchReason?: string;
}

export interface EventMatchContext extends SelfReportDateRange {
  event: EventWithRaces;
  seriesName?: string;
  otherSeriesNames?: string[];
  allowTestMode?: boolean;
  events: EventWithRaces[];
  drivers: Doc<"drivers">[];
  users: Doc<"users">[];
  reports: EventReport[];
}

const DISPLAY_CAR_NUMBER = /#\s*(\d{1,4})\b|\b(?:car|no\.?|number)\s*#?\s*(\d{1,4})\b|(?:^|[\s|])\s*(\d{1,3})\s*$/i;
const DISPLAY_CAR_STRIP = /#\s*\d{1,4}\b|\b(?:car|no\.?|number)\s*#?\s*\d{1,4}\b|(?:[|/\-–—]\s*\d{1,4}|\s+\d{1,3})\s*$/gi;

function extractCarNumberFromDisplayName(label: string | undefined): number | undefined {
  if (!label) return undefined;
  const match = label.match(DISPLAY_CAR_NUMBER);
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  return raw ? Number(raw) : undefined;
}

function stripDisplayDecorations(label: string): string {
  return label
    .replace(/[\[\({][^\]\)}]*[\]\)}]/g, " ")
    .replace(DISPLAY_CAR_STRIP, " ")
    .replace(/^[\s|/\-–—:.,]+|[\s|/\-–—:.,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractCleanedDisplayNames(labels: Array<string | undefined>): Set<string> {
  const cleaned = new Set<string>();
  for (const label of labels) {
    if (!label) continue;
    const whole = normalizeDriverName(stripDisplayDecorations(label));
    if (whole) cleaned.add(whole);
    if (label.includes("|")) {
      for (const segment of label.split("|")) {
        const part = normalizeDriverName(stripDisplayDecorations(segment));
        if (part) cleaned.add(part);
      }
    }
  }
  return cleaned;
}

function driverMatchesCleanedNames(
  cleanedNames: Set<string>,
  driver: Doc<"drivers">,
  allowInitialMatch: boolean,
): boolean {
  if (!cleanedNames.size) return false;
  const driverNames = [driver.driverName, driver.officialName].map(normalizeDriverName).filter(Boolean);
  for (const candidate of cleanedNames) {
    for (const target of driverNames) {
      if (candidate === target) return true;
      if (allowInitialMatch && isInitialLastNameMatch(candidate, target)) return true;
    }
  }
  return false;
}

function driverLookup(drivers: Doc<"drivers">[], users: Doc<"users">[]) {
  const usersById = new Map(users.map((user) => [user._id, user]));
  return (person: ParsedDriver, message: DiscordMessage): DriverIdentity => {
    const author = person.discordId && person.discordId === message.authorId;
    const mention = message.mentions?.find((entry) => entry.id === person.discordId);
    const username = mention?.username || (author ? message.authorUsername : "") || person.username;
    const displayNames = [mention?.displayName, mention?.globalName, author ? message.authorDisplayName : undefined];
    const names = [...displayNames, person.name];
    const normalizedUsername = normalizeUsername(username);
    const normalizedNames = new Set(names.map(normalizeDriverName).filter(Boolean));
    const cleanedNames = extractCleanedDisplayNames(names);
    const displayCarNumber = displayNames.map(extractCarNumberFromDisplayName).find((value) => value !== undefined);
    const unique = (predicate: (driver: Doc<"drivers">) => boolean) => {
      const matches = drivers.filter((driver) => {
        const linkedDiscordId = driver.userId ? usersById.get(driver.userId)?.discordId : undefined;
        return (!person.discordId || !linkedDiscordId || person.discordId === linkedDiscordId) && predicate(driver);
      });
      return matches.length === 1 ? matches[0] : undefined;
    };
    const driver =
      (person.discordId ? unique((entry) => !!entry.userId && usersById.get(entry.userId)?.discordId === person.discordId) : undefined) ??
      (normalizedUsername ? unique((entry) =>
        normalizeUsername(entry.username) === normalizedUsername ||
        (!!entry.userId && normalizeUsername(usersById.get(entry.userId)?.discordUsername) === normalizedUsername)
      ) : undefined) ??
      (person.carNumber !== undefined
        ? (unique((entry) => entry.driverNumber === person.carNumber) ??
          unique((entry) => entry.driverNumber === person.carNumber && driverMatchesCleanedNames(cleanedNames, entry, true)))
        : undefined) ??
      unique((entry) => normalizedNames.has(normalizeDriverName(entry.driverName)) ||
        normalizedNames.has(normalizeDriverName(entry.officialName))) ??
      (displayCarNumber !== undefined
        ? unique((entry) => entry.driverNumber === displayCarNumber && driverMatchesCleanedNames(cleanedNames, entry, true))
        : undefined) ??
      unique((entry) => driverMatchesCleanedNames(cleanedNames, entry, false)) ??
      unique((entry) => driverMatchesCleanedNames(cleanedNames, entry, true)) ??
      (displayCarNumber !== undefined ? unique((entry) => entry.driverNumber === displayCarNumber) : undefined);
    const user = driver?.userId ? usersById.get(driver.userId) : undefined;
    const rawName = names.find(Boolean) || username || undefined;
    const fallbackCarNumber = person.carNumber ?? displayCarNumber;
    const fallbackName = rawName && !driver && person.carNumber === undefined && displayCarNumber !== undefined
      ? (stripDisplayDecorations(rawName) || rawName)
      : rawName;

    return {
      driverId: driver?._id,
      discordId: person.discordId || user?.discordId,
      username: username || user?.discordUsername || driver?.username,
      name: driver?.driverName || fallbackName,
      carNumber: driver?.driverNumber ?? fallbackCarNumber,
    };
  };
}

function candidateDriver(identity: DriverIdentity): CandidateDriver {
  return {
    ...(identity.driverId ? { driverId: identity.driverId as Id<"drivers"> } : {}),
    name: identity.name ?? (identity.discordId ? `Discord user ${identity.discordId}` : "Unknown driver"),
    ...(identity.carNumber != null ? { carNumber: identity.carNumber } : {}),
  };
}

function candidateTicket(report: EventReport): CandidateTicket {
  return {
    reportId: report.reportId, ticketNumber: report.ticketNumber, raceNumber: report.raceNumber, isFinalized: report.isFinalized,
    expectedReportedDriverId: report.expectedReportedDriverId,
    expectedEventId: report.expectedEventId,
    expectedRaceId: report.expectedRaceId,
  };
}

function setMatch(candidate: SelfReportLinkCandidate, report: EventReport | undefined, match: AIMatchResult) {
  candidate.match = match;
  candidate.ticket = report ? candidateTicket(report) : null;
}

function driverKey(driver: DriverIdentity): string {
  if (driver.driverId) return `driver:${driver.driverId}`;
  if (driver.discordId) return `discord:${driver.discordId}`;
  if (driver.username) return `username:${normalizeUsername(driver.username)}`;
  if (driver.carNumber != null) return `car:${driver.carNumber}`;
  return `name:${normalizeDriverName(driver.name)}`;
}

async function candidateKey(messageId: string, atFault: DriverIdentity, affectedKey: string, parsed: ParsedSelfReport) {
  const incident = JSON.stringify([
    driverKey(atFault), affectedKey, normalizeTrackName(parsed.raceInfo.track), parsed.raceInfo.roundNumber,
    parsed.raceInfo.raceNumber, normalizeDriverName(parsed.lap), parsed.turn, normalizeDriverName(parsed.description),
  ]);
  const fingerprint = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(incident));
  const hex = Array.from(new Uint8Array(fingerprint), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${messageId}:${hex}`;
}

function messageInTimeRange(message: DiscordMessage, startDate: number, endDate: number): boolean {
  return message.timestamp === undefined || (message.timestamp >= startDate && message.timestamp <= endDate);
}

function buildDiscordMentionLabels(
  messages: DiscordMessage[],
  drivers: Doc<"drivers">[],
  users: Doc<"users">[],
): Map<string, string> {
  const labels = new Map<string, string>();
  const driversByUserId = new Map<Id<"users">, Doc<"drivers">>();
  for (const driver of drivers) {
    if (driver.userId && !driversByUserId.has(driver.userId)) driversByUserId.set(driver.userId, driver);
  }
  for (const user of users) {
    if (!user.discordId) continue;
    const driver = driversByUserId.get(user._id);
    const label = driver
      ? `${driver.driverName}${driver.driverNumber != null ? ` #${driver.driverNumber}` : ""}`
      : (user.officialName || user.name || user.discordUsername || "");
    if (label) labels.set(user.discordId, label);
  }
  const setPreferred = (id: string | undefined, displayName?: string, globalName?: string, username?: string) => {
    if (!id) return;
    const best = displayName || globalName || username;
    if (!best) return;
    if (displayName || !labels.has(id)) labels.set(id, best);
  };
  for (const message of messages) {
    setPreferred(message.authorId, message.authorDisplayName, undefined, message.authorUsername);
    for (const mention of message.mentions ?? []) {
      setPreferred(mention.id, mention.displayName, mention.globalName, mention.username);
    }
  }
  return labels;
}

function formatDiscordMentions(
  text: string,
  message: DiscordMessage,
  discordLabels: Map<string, string>,
  allowTestMode = false,
): string {
  if (!text.includes("<@")) return text;
  const pattern = allowTestMode ? /<@!?(\d+|test-mode-[\w-]+)>/gi : /<@!?(\d+)>/g;
  return text.replace(pattern, (raw, id: string) => {
    const mention = message.mentions?.find((entry) => entry.id === id);
    const label = mention?.displayName || mention?.globalName || mention?.username || discordLabels.get(id);
    return label ? `@${label}` : raw;
  });
}

function toChatHistoryMessage(
  message: DiscordMessage,
  discordLabels: Map<string, string>,
  allowTestMode = false,
): ChatHistoryMessage {
  const safeUrl = message.url && getDiscordMessageId(message.url) === message.id ? message.url : "";
  const formatted = formatDiscordMentions(message.content.trim(), message, discordLabels, allowTestMode);
  return {
    messageId: message.id,
    messageUrl: safeUrl,
    authorId: message.authorId,
    authorName: message.authorDisplayName || message.authorUsername || (message.authorId ? `Discord user ${message.authorId}` : "Unknown author"),
    timestamp: message.timestamp ?? 0,
    content: formatted.slice(0, 1000),
  };
}

function collectChatHistory(
  messages: DiscordMessage[],
  startDate: number,
  endDate: number,
  identity: { discordId?: string | null; username?: string | null },
  discordLabels: Map<string, string>,
  allowTestMode = false,
): ChatHistoryMessage[] {
  const targetDiscordId = identity.discordId?.trim() || "";
  const targetUsername = normalizeUsername(identity.username);
  if (!targetDiscordId && !targetUsername) return [];

  return messages
    .filter((message) => {
      if (!messageInTimeRange(message, startDate, endDate)) return false;
      if (targetDiscordId && message.authorId && message.authorId === targetDiscordId) return true;
      if (targetUsername && normalizeUsername(message.authorUsername) === targetUsername) return true;
      return false;
    })
    .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
    .map((message) => toChatHistoryMessage(message, discordLabels, allowTestMode));
}

export async function analyzeMessages(
  messages: DiscordMessage[],
  context: EventMatchContext,
  useAI: boolean,
  debug = false,
): Promise<LinkingResult> {
  const { reports, event, events, startDate, endDate } = context;
  const result: LinkingResult = {
    totalMessages: messages.length,
    truncated: false,
    selfReportMessages: 0,
    candidates: [],
    reportedUserChatHistories: [],
    linked: [],
    skipped: [],
    matcherUsed: "deterministic",
  };
  const resolve = driverLookup(context.drivers, context.users);
  const inputs: AISelfReportInput[] = [];
  const candidatesById = new Map<string, SelfReportLinkCandidate>();
  const candidateIdentities = new Map<string, { discordId?: string; username?: string }>();
  const authorMismatchCandidates = new Set<string>();
  const reportsById = new Map<string, EventReport>(reports.map((report) => [report.reportId, report]));
  const linkedMessageIds = new Set(reports.flatMap((report) => (report.selfReportMessageId ? [report.selfReportMessageId] : [])));

  const uniqueMessages: DiscordMessage[] = [];
  const seenMessageIds = new Set<string>();
  for (const message of messages) {
    if (seenMessageIds.has(message.id)) continue;
    seenMessageIds.add(message.id);
    uniqueMessages.push(message);
  }
  const discordLabels = buildDiscordMentionLabels(uniqueMessages, context.drivers, context.users);

  for (const message of uniqueMessages) {
    if (!testPatterns(message.content).hasLine1) continue;
    const parsedMessage = parseSelfReportMessages(message.content, message.authorId, context.allowTestMode);
    for (const reason of parsedMessage.errors) result.skipped.push({ messageId: message.id, reason });

    for (const parsed of parsedMessage.data) {
      const raceMatch = matchRace(parsed.raceInfo.track, parsed.raceInfo.raceNumber, events, {
        roundNumber: parsed.raceInfo.roundNumber,
        targetEventId: event._id,
        seriesName: context.seriesName,
        otherSeriesNames: context.otherSeriesNames,
        timestamp: message.timestamp,
        startDate,
        endDate,
      });
      const atFault = resolve({
        discordId: parsed.reportingDiscordId,
        name: parsed.reportingDriverName,
        username: parsed.reportingUsername,
        carNumber: parsed.reportingCarNumber,
      }, message);
      const otherDrivers = (parsed.otherDrivers.length ? parsed.otherDrivers : [{}]).map((driver) => resolve(driver, message));
      const isAlreadyLinked = linkedMessageIds.has(message.id);
      const hasSeriesDriver = !!atFault.driverId || otherDrivers.some((driver) => !!driver.driverId);
      const trackSpecified = !!normalizeTrackName(parsed.raceInfo.track);
      const belongsToEvent =
        raceMatch?.eventId === event._id &&
        ((raceMatch.matchType !== "fallback" && trackSpecified) || hasSeriesDriver);
      if (!isAlreadyLinked && !belongsToEvent) continue;

      const authorMismatch = !!message.authorId && (
        (!!parsed.reportingDiscordId && parsed.reportingDiscordId !== message.authorId) ||
        (!!atFault.discordId && atFault.discordId !== message.authorId)
      );

      result.selfReportMessages++;
      for (const affected of otherDrivers) {
        const candidateId = await candidateKey(message.id, atFault, driverKey(affected), parsed);
        if (candidatesById.has(candidateId)) continue;
        const warnings: string[] = [];
        if (authorMismatch) warnings.push("Discord message author does not match the named reporting driver");
        if (!atFault.driverId) warnings.push("Reporting driver was not found in this series");
        if (!affected.driverId) warnings.push("Involved party was not found in this series");
        if (!parsed.lap || !parsed.turn) warnings.push("Lap or turn is missing");
        if (raceMatch && raceMatch.eventId !== event._id) warnings.push("Message points to a different event");
        else if (!raceMatch?.raceId) warnings.push("Confirm the race session before linking");
        else if (!raceMatch.autoLinkEligible) warnings.push("Confirm the event and message date before linking");

        const displayDescription = formatDiscordMentions(parsed.description, message, discordLabels, context.allowTestMode);
        const candidate: SelfReportLinkCandidate = {
          candidateId, messageId: message.id, messageUrl: message.url, parsed, displayDescription, raceMatch,
          reportingDriver: candidateDriver(atFault),
          reportedDriver: candidateDriver(affected),
          match: null, ticket: null, linked: false, warnings,
        };
        const input: AISelfReportInput = {
          candidateId, messageId: message.id, messageUrl: message.url,
          reportingDriverId: atFault.driverId, reportingDiscordId: atFault.discordId,
          reportingUsername: atFault.username, reportingDriverName: atFault.name ?? null,
          reportingDriverNumber: atFault.carNumber ?? null,
          reportedDriverId: affected.driverId, reportedDiscordId: affected.discordId,
          reportedUsername: affected.username, reportedDriverName: affected.name ?? null,
          reportedDriverNumber: affected.carNumber ?? null,
          eventId: event._id, seriesId: event.seriesId, trackName: event.trackName,
          raceNumber: raceMatch?.raceNumber ?? parsed.raceInfo.raceNumber,
          raceId: raceMatch?.raceId ?? undefined, raceMatchEligible: raceMatch?.autoLinkEligible ?? false,
          lap: parsed.lap, turn: parsed.turn,
          description: displayDescription,
        };
        candidatesById.set(candidateId, candidate);
        if (authorMismatch) authorMismatchCandidates.add(candidateId);
        candidateIdentities.set(candidateId, {
          discordId: atFault.discordId || message.authorId || undefined,
          username: atFault.username || message.authorUsername || undefined,
        });
        if (raceMatch?.eventId === event._id) inputs.push(input);
      }
    }
  }

  const messagesToReconcile = new Set<string>();
  for (const report of reports) {
    const messageId = report.selfReportMessageId;
    if (!messageId || !seenMessageIds.has(messageId)) continue;
    const candidate = candidatesById.get(report.selfReportCandidateId ?? "");
    if (candidate && candidate.messageId === messageId) {
      attachExistingLink(candidate, report);
    } else {
      messagesToReconcile.add(messageId);
      const ticket = report.ticketNumber === null ? "a ticket" : `ticket #${report.ticketNumber}`;
      result.skipped.push({ messageId, reason: `A message linked to ${ticket} changed or has a legacy link. Check the existing link before linking this message again.` });
    }
  }
  for (const candidate of candidatesById.values()) {
    if (!candidate.linked && messagesToReconcile.has(candidate.messageId)) {
      candidate.warnings.push("An existing link for this message needs staff reconciliation");
    }
  }

  const matchableReports = reports.filter((report) => report.status !== "rejected");
  const openReports = matchableReports.filter((report) => !report.isFinalized);
  const finalizedReports = matchableReports.filter((report) => report.isFinalized);
  const eligibleInputs = inputs.filter((input) => !candidatesById.get(input.candidateId!)?.linked && !messagesToReconcile.has(input.messageId));
  const matches = await matchSelfReportsWithAI(
    eligibleInputs,
    openReports,
    debug,
    useAI,
  );
  const matchedOrSuggestedReportIds = new Set<string>();
  const matchedOpenCandidateIds = new Set<string>();
  let hasConfirmedNoMatch = false;
  for (const match of matches) {
    const candidate = candidatesById.get(match.candidateId);
    if (!candidate) continue;
    const resolvedReportId = match.matchedReportId ?? match.suggestedReportId ?? "";
    const resolvedReport = resolvedReportId ? reportsById.get(resolvedReportId) : undefined;
    const isAuthorMismatch = authorMismatchCandidates.has(match.candidateId);
    const finalMatch: AIMatchResult = isAuthorMismatch
      ? {
          ...match,
          matchedReportId: null,
          ...(resolvedReportId ? { suggestedReportId: resolvedReportId } : {}),
          autoLinkEligible: false,
          matchReason: match.matchReason.includes("author mismatch")
            ? match.matchReason
            : `${match.matchReason} (author mismatch requires manual review)`,
        }
      : match;
    setMatch(candidate, resolvedReport, finalMatch);
    if (resolvedReport) matchedOrSuggestedReportIds.add(resolvedReport.reportId);
    if (match.matchedReportId) matchedOpenCandidateIds.add(match.candidateId);
    if (finalMatch.noMatchConfirmed) {
      hasConfirmedNoMatch = true;
      const identity = candidateIdentities.get(match.candidateId);
      if (identity) {
        candidate.reportedUserChatHistory = collectChatHistory(
          uniqueMessages, startDate, endDate, identity, discordLabels, context.allowTestMode,
        );
      }
    }
  }

  if (finalizedReports.length) {
    const unmatchedInputs = eligibleInputs.filter((input) => !matchedOpenCandidateIds.has(input.candidateId!));
    if (unmatchedInputs.length) {
      for (const finalizedMatch of matchSelfReportsDeterministic(unmatchedInputs, finalizedReports)) {
        const candidate = candidatesById.get(finalizedMatch.candidateId);
        if (!candidate) continue;
        const resolvedReportId = finalizedMatch.matchedReportId ?? finalizedMatch.suggestedReportId ?? "";
        const resolvedReport = resolvedReportId ? reportsById.get(resolvedReportId) : undefined;
        if (!resolvedReport) continue;
        const beatsOpenSuggestion = !candidate.ticket ||
          (!!finalizedMatch.matchedReportId && finalizedMatch.confidence > (candidate.match?.confidence ?? 0));
        if (!beatsOpenSuggestion) continue;
        setMatch(candidate, resolvedReport, { ...finalizedMatch, autoLinkEligible: false });
        candidate.reportedUserChatHistory = undefined;
      }
    }
  }
  for (const candidate of candidatesById.values()) {
    if (candidate.linked && candidate.ticket) matchedOrSuggestedReportIds.add(candidate.ticket.reportId);
  }

  if (hasConfirmedNoMatch) {
    for (const report of openReports) {
      if (report.alreadyLinked || matchedOrSuggestedReportIds.has(report.reportId)) continue;
      const history = collectChatHistory(uniqueMessages, startDate, endDate, {
        discordId: report.reportedDiscordId,
        username: report.reportedUsername,
      }, discordLabels, context.allowTestMode);
      if (!history.length) continue;
      result.reportedUserChatHistories.push({
        reportId: report.reportId,
        ticketNumber: report.ticketNumber,
        reportedDriverName: report.reportedDriverName ?? "Reported driver",
        ...(report.reportedDriverNumber != null ? { reportedDriverNumber: report.reportedDriverNumber } : {}),
        messages: history,
      });
    }
  }

  result.candidates = [...candidatesById.values()];
  if (matches.some((match) => match.matcherUsed === "ai")) result.matcherUsed = "ai";
  return result;

  function attachExistingLink(candidate: SelfReportLinkCandidate, report: EventReport) {
    candidate.linked = true;
    setMatch(candidate, report, {
      candidateId: candidate.candidateId,
      messageId: candidate.messageId,
      matchedReportId: report.reportId,
      confidence: report.selfReportMatchConfidence ?? 0,
      autoLinkEligible: false,
      matchReason: report.selfReportMatchReason ?? "Previously linked",
      matcherUsed: "deterministic",
    });
  }
}

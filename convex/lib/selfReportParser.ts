export interface ParsedSelfReport {
  reportingDiscordId: string;
  reportedDiscordId: string;
  reportingDriverName?: string;
  reportedDriverName?: string;
  raceInfo: {
    track: string;
    raceNumber: number;
  };
  lap: string;
  turn: string;
  description: string;
  rawContent: string;
}

export interface ParseResult {
  success: boolean;
  data?: ParsedSelfReport;
  error?: string;
}

const DISCORD_MENTION_REGEX = /<@!?(\d+)>/g;

function extractDiscordId(text: string): string | null {
  const matches = text.matchAll(DISCORD_MENTION_REGEX);
  const ids = Array.from(matches, (m) => m[1]);
  return ids.length > 0 ? ids[0] : null;
}

function extractDriverName(text: string): string | null {
  const afterMention = text.replace(/<@!?\d+>/, "").trim();
  
  const withCarNumber = afterMention.match(/^#?\d+\s+(.+)$/);
  if (withCarNumber) {
    return withCarNumber[1].trim();
  }
  
  if (afterMention.length > 0 && !afterMention.match(/^<@|^#?\d+$/)) {
    return afterMention;
  }
  
  return null;
}

const LINE_PATTERNS_WITH_ANCHOR = {
  reportingDriver: /^(?:1:\s*)?Your Name\s*&\s*Car Number:\s*/i,
  reportedDriver: /^(?:2:\s*)?Name\s*&\s*Car Number of Other Driver:\s*/i,
  race: /^(?:3:\s*)?Race and Race Number:\s*/i,
  location: /^(?:4:\s*)?Lap Number and Location:\s*/i,
  description: /^(?:5:\s*)?Description of Incident:\s*/i,
};

const LINE_PATTERNS_SEARCH = {
  reportingDriver: /(?:1:\s*)?Your Name\s*&\s*Car Number:\s*/i,
  reportedDriver: /(?:2:\s*)?Name\s*&\s*Car Number of Other Driver:\s*/i,
  race: /(?:3:\s*)?Race and Race Number:\s*/i,
  location: /(?:4:\s*)?Lap Number and Location:\s*/i,
  description: /(?:5:\s*)?Description of Incident:\s*/i,
};

const LINE_PATTERNS = LINE_PATTERNS_WITH_ANCHOR;

function extractRaceInfo(text: string): { track: string; raceNumber: number } | null {
  const normalized = text.trim();
  const lower = normalized.toLowerCase();
  
  const patterns = [
    /^(.+?)\s+[rR](\d+)$/,
    /^(.+?)\s+[rR]ace\s*(\d+)$/,
    /^(.+?)\s+-\s*[rR]ace\s*(\d+)$/,
    /^(.+?)\s+[rR]ace\s*[nN]umber\s*(\d+)$/,
    /^.*race\s*(\d+)$/i,
  ];
  
  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (match) {
      if (match.length === 3) {
        const track = match[1].trim();
        const raceNumber = parseInt(match[2], 10);
        if (track && !isNaN(raceNumber)) {
          return { track, raceNumber };
        }
      } else if (match.length === 2) {
        const raceNumber = parseInt(match[1], 10);
        if (!isNaN(raceNumber)) {
          return { track: normalized.replace(/\s*[rR]ace\s*\d+$/i, "").trim(), raceNumber };
        }
      }
    }
  }
  
  const lastRaceMatch = lower.match(/\s+(?:r|race)\s*(\d+)\s*$/);
  if (lastRaceMatch) {
    const track = normalized.substring(0, normalized.length - lastRaceMatch[0].length).trim();
    const raceNumber = parseInt(lastRaceMatch[1], 10);
    if (track && !isNaN(raceNumber)) {
      return { track, raceNumber };
    }
  }
  
  return {
    track: normalized,
    raceNumber: 1,
  };
}

function extractLocation(text: string): { lap: string; turn: string } | null {
  const normalized = text.trim().toLowerCase();
  
  if (normalized === "unknown" || normalized.length < 2) {
    return { lap: "", turn: "" };
  }
  
  let lap = "";
  let turn = "";
  
  const fullPatterns = [
    /(?:lap\s*)?(\d+)\s*[,\s]\s*(?:turn|t)\s*(\d+)/i,
    /lap\s*(\d+)\s+(?:turn|t)\s*(\d+)/i,
    /l(\d+)\s*t(\d+)/i,
    /last\s*lap\s*[,\s]?\s*(?:turn|t)\s*(\d+)/i,
  ];
  
  for (const pattern of fullPatterns) {
    const match = normalized.match(pattern);
    if (match) {
      if (pattern.source.includes("last")) {
        lap = "last";
        turn = match[1];
      } else {
        lap = match[1];
        turn = match[2];
      }
      return { lap, turn };
    }
  }
  
  const lapOnlyMatch = normalized.match(/lap\s*(\d+|last)/i) || normalized.match(/l(\d+)/i);
  if (lapOnlyMatch) {
    lap = lapOnlyMatch[1];
  }
  
  const turnOnlyMatch = normalized.match(/(?:turn|t)\s*(\d+)/i);
  if (turnOnlyMatch) {
    turn = turnOnlyMatch[1];
  }
  
  if (lap || turn) {
    return { lap, turn };
  }
  
  return null;
}

export function parseSelfReportMessage(content: string): ParseResult {
  if (!content || typeof content !== "string") {
    return { success: false, error: "Invalid message content" };
  }
  
  const lines = content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  
  if (lines.length < 5) {
    return { success: false, error: "Message must have at least 5 lines" };
  }
  
  const result: Partial<ParsedSelfReport> = {
    rawContent: content,
  };
  
  for (const line of lines) {
    if (LINE_PATTERNS.reportingDriver.test(line)) {
      const value = line.replace(LINE_PATTERNS.reportingDriver, "").trim();
      const discordId = extractDiscordId(value);
      if (!discordId) {
        return { success: false, error: "Line 1: No valid Discord mention found for reporting driver" };
      }
      result.reportingDiscordId = discordId;
      const name = extractDriverName(value);
      if (name) {
        result.reportingDriverName = name;
      }
    } else if (LINE_PATTERNS.reportedDriver.test(line)) {
      const value = line.replace(LINE_PATTERNS.reportedDriver, "").trim();
      const discordId = extractDiscordId(value);
      if (!discordId) {
        return { success: false, error: "Line 2: No valid Discord mention found for reported driver" };
      }
      result.reportedDiscordId = discordId;
      const name = extractDriverName(value);
      if (name) {
        result.reportedDriverName = name;
      }
    } else if (LINE_PATTERNS.race.test(line)) {
      const value = line.replace(LINE_PATTERNS.race, "").trim();
      const raceInfo = extractRaceInfo(value);
      result.raceInfo = raceInfo ?? undefined;
    } else if (LINE_PATTERNS.location.test(line)) {
      const value = line.replace(LINE_PATTERNS.location, "").trim();
      const location = extractLocation(value);
      if (location) {
        result.lap = location.lap;
        result.turn = location.turn;
      }
    } else if (LINE_PATTERNS.description.test(line)) {
      const value = line.replace(LINE_PATTERNS.description, "").trim();
      result.description = value;
    }
  }
  
  if (!result.reportingDiscordId) {
    return { success: false, error: "Line 1: Missing or invalid reporting driver Discord mention" };
  }
  if (!result.reportedDiscordId) {
    return { success: false, error: "Line 2: Missing or invalid reported driver Discord mention" };
  }
  if (!result.raceInfo) {
    return { success: false, error: "Line 3: Missing race information" };
  }
  
  return {
    success: true,
    data: result as ParsedSelfReport,
  };
}

export function isSelfReportFormat(content: string): boolean {
  if (!content || typeof content !== "string") return false;
  
  const hasLine1 = LINE_PATTERNS_SEARCH.reportingDriver.test(content);
  const hasLine2 = LINE_PATTERNS_SEARCH.reportedDriver.test(content);
  
  return hasLine1 && hasLine2;
}

export function testPatterns(content: string): { hasLine1: boolean; hasLine2: boolean } {
  if (!content || typeof content !== "string") return { hasLine1: false, hasLine2: false };
  
  return {
    hasLine1: LINE_PATTERNS_SEARCH.reportingDriver.test(content),
    hasLine2: LINE_PATTERNS_SEARCH.reportedDriver.test(content),
  };
}

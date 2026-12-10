export interface ParsedDriver {
  discordId?: string;
  username?: string;
  name?: string;
  carNumber?: number;
}

export interface ParsedSelfReport {
  blockIndex: number;
  reportingDiscordId: string;
  reportedDiscordId: string;
  reportedDiscordIds: string[];
  reportingDriverName?: string;
  reportingUsername?: string;
  reportedDriverName?: string;
  reportingCarNumber?: number;
  reportedCarNumbers: number[];
  otherDrivers: ParsedDriver[];
  raceInfo: { track: string; raceNumber: number | null; roundNumber?: number };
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

export interface ParseMessagesResult {
  success: boolean;
  data: ParsedSelfReport[];
  errors: string[];
}

const MENTION = /<@!?(\d+)>|(?<![\w<])@([a-z0-9_][a-z0-9_.]*[a-z0-9_]|[a-z0-9_])/gi;
const TEST_MODE_MENTION = /<@!?(\d+|test-mode-[\w-]+)>|(?<![\w<])@(test-mode-[\w-]+|[a-z0-9_][a-z0-9_.]*[a-z0-9_]|[a-z0-9_])/gi;
const UNKNOWN_DRIVER = /^(?:unknown|none|n\/a|[-–—])$/i;
const LABELS = [
  /^(?:1\s*[:.)]\s*)?Your Name\s*(?:&|and)\s*Car Number\s*:/i,
  /^(?:2\s*[:.)]\s*)?Name\s*(?:&|and)\s*Car Number of Other Drivers?\s*:/i,
  /^(?:3\s*[:.)]\s*)?(?:Race|Track|Event)(?:\s*(?:&|and)\s*(?:Race|Session)\s*(?:Number|#))?\s*:/i,
  /^(?:4\s*[:.)]\s*)?Lap\s*(?:Numb?er|#)?\s*(?:&|and)\s*(?:Location|Turn)\s*:/i,
  /^(?:5\s*[:.)]\s*)?Description(?:\s+of\s+Incident)?\s*:/i,
];
const ROUND = /\b(?:round|rd)\.?\s*#?(\d+)\b/i;
const RACE = /\b(?:race\s*(?:number\s*)?#?\s*|r\s*)(\d+)\b/gi;

function parseDrivers(text: string, allowTestMode: boolean): ParsedDriver[] {
  const mentionPattern = allowTestMode ? TEST_MODE_MENTION : MENTION;
  if (UNKNOWN_DRIVER.test(text)) return [];
  return text.split(/\s*[,;/&]\s*|\s+and\s+/i).flatMap((part) => {
    const mentions = Array.from(part.matchAll(mentionPattern));
    const carPattern = /(?:\b(?:car|no\.?|number)\s*#?\s*|#\s*)(\d+)\b|^\s*(\d+)\b|\s+(\d+)\s*$/gi;
    const parseDetails = (value: string): ParsedDriver => {
      const inline = value.replace(mentionPattern, "");
      const car = [...inline.matchAll(carPattern)][0];
      const name = inline.replace(carPattern, "").replace(/^[\s:()\-.,|]+|[\s:()\-.,|]+$/g, "");
      return {
        ...(name && !UNKNOWN_DRIVER.test(name) ? { name } : {}),
        ...(car ? { carNumber: Number(car[1] ?? car[2] ?? car[3]) } : {}),
      };
    };
    if (mentions.length === 0) {
      const details = parseDetails(part);
      return details.name !== undefined || details.carNumber !== undefined ? [details] : [];
    }
    return mentions.map((mention, index) => {
      const start = index === 0 ? 0 : mention.index;
      const end = mentions[index + 1]?.index ?? part.length;
      const details = parseDetails(part.slice(start, end));
      if (!mention[1] && details.name) {
        return {
          ...details,
          name: `${mention[2]} ${details.name}`,
        };
      }
      return {
        ...(mention[1] ? { discordId: mention[1] } : { username: mention[2] }),
        ...details,
      };
    });
  });
}

function extractRaceInfo(text: string): ParsedSelfReport["raceInfo"] {
  const round = text.match(ROUND);
  const races = [...text.matchAll(RACE)];
  const track = text.replace(ROUND, "").replace(RACE, "").replace(/^[\s,;:\-–—]+|[\s,;:\-–—]+$/g, "").replace(/\s+/g, " ");
  const raceNumber = races.at(-1)?.[1];
  return {
    track,
    raceNumber: raceNumber ? Number(raceNumber) : null,
    ...(round ? { roundNumber: Number(round[1]) } : {}),
  };
}

function extractLocation(text: string, description: string): { lap: string; turn: string } {
  const source = !text || /^unknown$/i.test(text) ? description : text;
  const lap = /\blast\s+lap\b|\blap\s+last\b/i.test(source)
    ? "last"
    : source.match(/\b(?:lap\s*#?\s*|l)(\d+)(?=\b|t\d)/i)?.[1]
      ?? (source === text ? source.match(/^\s*(\d+)(?=\s*[, ]\s*(?:t|turn))/i)?.[1] : undefined)
      ?? "";
  const numericTurn = source.match(/(?:\b|(?<=\d))(?:turn\s*#?\s*|t\s*)(\d+(?:\s*\/\s*\d+)*)\b/i)?.[1] ?? "";
  if (numericTurn) return { lap, turn: numericTurn.replace(/\s+/g, "") };
  if (source !== text) return { lap, turn: "" };
  const namedLocation = text
    .replace(/\blast\s+lap\b|\blap\s+last\b/gi, "")
    .replace(/\b(?:lap\s*#?\s*|l)\d+\b/gi, "")
    .replace(/\blap\b/gi, "")
    .replace(/^[\s,;:\-–—]+|[\s,;:\-–—]+$/g, "")
    .replace(/\s+/g, " ");
  return { lap, turn: namedLocation && !UNKNOWN_DRIVER.test(namedLocation) ? namedLocation : "" };
}

function normalizedLine(line: string): string {
  return line.replace(/^\s*(?:>\s*)?\**\s*/, "");
}

function parseBlock(lines: string[], blockIndex: number, authorId: string | undefined, allowTestMode: boolean): ParseResult {
  const fields: string[] = [];
  let next = 0;
  for (let index = 0; index < lines.length && next < LABELS.length; index++) {
    const line = normalizedLine(lines[index]);
    const label = line.match(LABELS[next]);
    if (!label) continue;
    const value = line.slice(label[0].length).replace(/^\*{1,2}/, "").trim();
    fields.push(next === 4 ? [value, ...lines.slice(index + 1)].join("\n").trim() : value);
    next++;
  }
  if (next < LABELS.length) return { success: false, error: `Missing template line ${next + 1}` };

  const [reporter] = parseDrivers(fields[0], allowTestMode);
  const reportingDiscordId = reporter?.discordId ?? authorId ?? "";
  if (!reporter && !reportingDiscordId) {
    return { success: false, error: "Line 1: No author or reporting driver found" };
  }
  if (!fields[2]) return { success: false, error: "Line 3: Missing race information" };

  const otherDrivers = parseDrivers(fields[1], allowTestMode);
  const reportedDiscordIds = [...new Set(otherDrivers.flatMap((driver) => driver.discordId ? [driver.discordId] : []))];
  const reportedCarNumbers = [...new Set(otherDrivers.flatMap((driver) => driver.carNumber === undefined ? [] : [driver.carNumber]))];
  return {
    success: true,
    data: {
      blockIndex,
      reportingDiscordId,
      reportedDiscordId: reportedDiscordIds[0] ?? "",
      reportedDiscordIds,
      otherDrivers,
      reportedCarNumbers,
      ...(reporter?.username ? { reportingUsername: reporter.username } : {}),
      ...(reporter?.name ? { reportingDriverName: reporter.name } : {}),
      ...(otherDrivers[0]?.name ? { reportedDriverName: otherDrivers[0].name } : {}),
      ...(reporter?.carNumber !== undefined ? { reportingCarNumber: reporter.carNumber } : {}),
      raceInfo: extractRaceInfo(fields[2]),
      ...extractLocation(fields[3], fields[4]),
      description: fields[4],
      rawContent: lines.join("\n").trim(),
    },
  };
}

export function parseSelfReportMessages(content: string, authorId?: string, allowTestMode = false): ParseMessagesResult {
  const lines = typeof content === "string" ? content.split(/\r?\n/) : [];
  const starts = lines.flatMap((line, index) => LABELS[0].test(normalizedLine(line)) ? [index] : []);
  const data: ParsedSelfReport[] = [];
  const errors: string[] = [];
  starts.forEach((start, index) => {
    const result = parseBlock(lines.slice(start, starts[index + 1]), index, authorId, allowTestMode);
    if (result.data) data.push(result.data);
    else errors.push(`Block ${index + 1}: ${result.error}`);
  });
  if (starts.length === 0) errors.push("No self-report template found");
  return { success: data.length > 0, data, errors };
}

export function parseSelfReportMessage(content: string, authorId?: string, allowTestMode = false): ParseResult {
  const result = parseSelfReportMessages(content, authorId, allowTestMode);
  return result.data[0]?.blockIndex === 0
    ? { success: true, data: result.data[0] }
    : { success: false, error: result.errors[0] };
}

export function isSelfReportFormat(content: string): boolean {
  const { hasLine1, hasLine2 } = testPatterns(content);
  return hasLine1 && hasLine2;
}

export function testPatterns(content: string): { hasLine1: boolean; hasLine2: boolean } {
  const lines = typeof content === "string" ? content.split(/\r?\n/).map(normalizedLine) : [];
  return {
    hasLine1: lines.some((line) => LABELS[0].test(line)),
    hasLine2: lines.some((line) => LABELS[1].test(line)),
  };
}

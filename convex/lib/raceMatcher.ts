export interface EventWithRaces {
  _id: string;
  trackName: string;
  eventDate: number;
  eventNumber?: number;
  seriesId: string;
  races: Array<{
    _id: string;
    raceNumber: number;
    sessionName?: string;
  }>;
}

export interface RaceMatchResult {
  eventId: string;
  raceId: string | null;
  trackName: string;
  raceNumber: number | null;
  autoLinkEligible: boolean;
  confidence: number;
  matchType: "exact" | "fuzzy" | "fallback";
}

const TRACK_ALIASES: Record<string, string[]> = {
  nurburgring: ["nurb", "nürburgring", "nurburgring", "nordschleife", "n ring", "nring"],
  spa: ["spa", "francorchamps", "spa-francorchamps"],
  monza: ["monza", "autodromo nazionale monza"],
  silverstone: ["silverstone", "silverstone circuit"],
  imola: ["imola", "autodromo enzo e dino ferrari"],
  barcelonacatalunya: ["barcelona", "catalunya", "catalunya barcelona"],
  red_bull_ring: ["red bull ring", "spielberg", "rbr", "a1 ring"],
  hungaroring: ["hungaroring", "hungary", "budapest"],
  zandvoort: ["zandvoort", "circuit zandvoort"],
  suzuka: ["suzuka", "suzuka international racing course"],
  fuji: ["fuji", "fuji speedway"],
  bathurst: ["bathurst", "mount panorama", "panorama"],
  laguna_seca: ["laguna seca", "weathertech raceway laguna seca"],
  road_atlanta: ["road atlanta", "atlanta"],
  daytona: ["daytona", "daytona international speedway"],
  indianapolis: ["indianapolis", "ims", "indy"],
  le_mans: ["lemans", "le mans", "sarth", "bugatti"],
  brands_hatch: ["brands hatch", "brands"],
  donington: ["donington", "donington park"],
  oulton_park: ["oulton", "oulton park"],
  snetterton: ["snetterton"],
  kyalami: ["kyalami", "kyalami grand prix circuit"],
  watkins_glen: ["watkins glen", "the glen"],
  sebring: ["sebring", "sebring international raceway"],
  las_vegas: ["vegas", "las vegas"],
  cota: ["cota", "circuit of the americas", "americas"],
  paul_ricard: ["paul ricard", "ricard", "circuit paul ricard"],
  zolder: ["zolder"],
  algarve: ["algarve", "portimao", "autodromo internacional do algarve"],
  mugello: ["mugello"],
  misano: ["misano", "misano world circuit"],
  valencia: ["valencia", "circuit ricardo tormo"],
  hockenheim: ["hockenheim", "hockenheimring"],
  oschersleben: ["oschersleben"],
  slovakiaring: ["slovakia ring", "slovakiaring", "slovakia"],
  brno: ["brno", "automotodrom brno"],
  nelson_ledesma: ["nelson ledesma", "cordoba"],
};

export function normalizeTrackName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(?:circuit|track|speedway|international|raceway|autodromo|automotodrom|am|ams|pro|split|rookies?|r1|r2)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function getCanonicalName(normalizedName: string): string | undefined {
  return Object.entries(TRACK_ALIASES).find(([, aliases]) =>
    aliases.some((alias) => ` ${normalizedName} `.includes(` ${normalizeTrackName(alias)} `))
  )?.[0];
}

function levenshteinDistance(a: string, b: string): number {
  const matrix: number[][] = [];
  
  for (let i = 0; i <= b.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= a.length; j++) {
    matrix[0][j] = j;
  }
  
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }
  
  return matrix[b.length][a.length];
}

function similarityScore(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  
  const distance = levenshteinDistance(a, b);
  return 1 - distance / maxLen;
}

export interface RaceMatchOptions {
  roundNumber?: number;
  targetEventId?: string;
  seriesName?: string;
  otherSeriesNames?: readonly string[];
  timestamp?: number;
  startDate?: number;
  endDate?: number;
}

function normalizeLabel(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function containsWholeLabel(haystack: string, needle: string): boolean {
  return needle.length >= 3 && ` ${haystack} `.includes(` ${needle} `);
}

function stripSeriesSuffix(normalizedSeries: string): string {
  return normalizedSeries
    .replace(/\b(?:season\s*\d+|s\d+|series|championship|cup|league|racing)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function getSeriesLabelVariants(seriesName?: string): { full: string; base?: string } {
  if (!seriesName) return { full: "" };
  const full = normalizeLabel(seriesName);
  if (!full) return { full: "" };
  const base = stripSeriesSuffix(full);
  return base.length >= 4 && base !== full ? { full, base } : { full };
}

function stripSeriesPrefix(parsedTrack: string, seriesName?: string): string {
  const normalizedInput = normalizeLabel(parsedTrack);
  const { full, base } = getSeriesLabelVariants(seriesName);
  for (const label of [full, base].filter((value): value is string => !!value)) {
    if (containsWholeLabel(normalizedInput, label)) {
      return ` ${normalizedInput} `.replace(` ${label} `, " ").replace(/\s+/g, " ").trim();
    }
  }
  return parsedTrack;
}

function mentionsOtherSeries(
  parsedTrack: string,
  seriesName?: string,
  otherSeriesNames?: readonly string[],
): boolean {
  if (!otherSeriesNames?.length) return false;
  const normalizedInput = normalizeLabel(parsedTrack);
  if (!normalizedInput) return false;
  const current = getSeriesLabelVariants(seriesName);
  const others = otherSeriesNames
    .map(getSeriesLabelVariants)
    .filter((other) => other.full && other.full !== current.full);

  if (current.full && containsWholeLabel(normalizedInput, current.full)) return false;
  if (others.some((other) => containsWholeLabel(normalizedInput, other.full))) return true;

  const currentBaseShared = !!current.base && others.some((other) =>
    other.base === current.base || containsWholeLabel(other.full, current.base!),
  );
  if (current.base && !currentBaseShared && containsWholeLabel(normalizedInput, current.base)) {
    return false;
  }

  return others.some((other) =>
    !!other.base &&
    other.base !== current.base &&
    (!current.full || !containsWholeLabel(current.full, other.base)) &&
    containsWholeLabel(normalizedInput, other.base),
  );
}

export function matchTrack(parsedTrack: string, eventTrack: string) {
  const track = normalizeTrackName(parsedTrack);
  const other = normalizeTrackName(eventTrack);
  if (!track || !other) return null;
  if (track === other) return { confidence: 1, matchType: "exact" } as const;

  const canonical = getCanonicalName(track);
  if (canonical && canonical === getCanonicalName(other)) {
    return { confidence: 0.95, matchType: "exact" } as const;
  }
  if (Math.min(track.length, other.length) > 2 &&
      (` ${other} `.includes(` ${track} `) || ` ${track} `.includes(` ${other} `))) {
    return { confidence: 0.85, matchType: "fuzzy" } as const;
  }
  const similarity = similarityScore(track, other);
  return similarity > 0.5 ? { confidence: similarity * 0.75, matchType: "fuzzy" } as const : null;
}

export function matchRace(
  parsedTrack: string,
  parsedRaceNumber: number | null,
  events: EventWithRaces[],
  options: RaceMatchOptions = {},
): RaceMatchResult | null {
  const { roundNumber, targetEventId, seriesName, otherSeriesNames, timestamp, startDate, endDate } = options;
  if (mentionsOtherSeries(parsedTrack, seriesName, otherSeriesNames)) {
    return null;
  }
  const effectiveTrack = stripSeriesPrefix(parsedTrack, seriesName);
  const withinWindow = timestamp === undefined ||
    (timestamp >= (startDate ?? -Infinity) && timestamp < (endDate ?? Infinity));
  const trackSpecified = !!normalizeTrackName(effectiveTrack);
  const matches = events.flatMap((event) => {
    if (roundNumber !== undefined && event.eventNumber !== roundNumber) return [];
    const track = matchTrack(effectiveTrack, event.trackName);
    const roundOnly = roundNumber !== undefined && !trackSpecified;
    const inferFromWindow = !trackSpecified && event._id === targetEventId && withinWindow;
    if (!track && !roundOnly && !inferFromWindow) return [];

    return [{
      event,
      distance: timestamp === undefined ? 0 : Math.abs(event.eventDate - timestamp),
      confidence: track?.confidence ?? (roundOnly ? 0.95 : 0.75),
      matchType: track?.matchType ?? (roundOnly ? "exact" : "fallback"),
    } satisfies { event: EventWithRaces; distance: number; confidence: number; matchType: RaceMatchResult["matchType"] }];
  });

  // Choose the event before checking session numbers. A session that exists
  // only at a different occurrence of the track cannot identify the event.
  matches.sort((a, b) =>
    Number(b.confidence >= 0.85) - Number(a.confidence >= 0.85) ||
    a.distance - b.distance || b.confidence - a.confidence ||
    Number(b.event._id === targetEventId) - Number(a.event._id === targetEventId));
  const [best, alternative] = matches;
  if (!best) return null;

  const sessions = parsedRaceNumber === null ? best.event.races :
    best.event.races.filter((race) => race.raceNumber === parsedRaceNumber);
  const race = sessions.length === 1 ? sessions[0] : undefined;
  const ambiguousEvent = alternative && alternative.confidence >= 0.85 &&
    Math.abs(alternative.distance - best.distance) < 6 * 60 * 60 * 1000;
  const compatibleEvent = (targetEventId === undefined || best.event._id === targetEventId) && withinWindow;
  return {
    eventId: best.event._id,
    raceId: race?._id ?? null,
    trackName: best.event.trackName,
    raceNumber: race?.raceNumber ?? parsedRaceNumber,
    confidence: compatibleEvent && !ambiguousEvent ? best.confidence : Math.min(best.confidence, 0.75),
    matchType: best.matchType,
    autoLinkEligible: compatibleEvent && !ambiguousEvent && !!race && best.confidence >= 0.85,
  };
}

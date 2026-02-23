export interface EventWithRaces {
  _id: string;
  trackName: string;
  eventDate: number;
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
  raceNumber: number;
  confidence: number;
  matchType: "exact" | "fuzzy" | "fallback";
}

const TRACK_ALIASES: Record<string, string[]> = {
  nurburgring: ["nurb", "nürburgring", "nurburgring", "nordschleife", "gp"],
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
  bathurst: ["bathurst", "mount panorama"],
  laguna_seca: ["laguna seca", "weathertech raceway laguna seca"],
  road_atlanta: ["road atlanta", "atlanta"],
  daytona: ["daytona", "daytona international speedway"],
  indianapolis: ["indianapolis", "ims", "indy"],
  le_mans: ["lemans", "le mans", "sarth", "bugatti"],
  brands_hatch: ["brands hatch", "brands"],
  donington: ["donington", "donington park"],
  oulton_park: ["oulton", "oulton park"],
  snetterton: ["snetterton"],
  oulton: ["oulton"],
  kyalami: ["kyalami", "kyalami grand prix circuit"],
  mount_panorama: ["mount panorama", "bathurst", "panorama"],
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
  slovakiaring: ["slovakia ring", "slovakiaring"],
  slovakia: ["slovakia", "slovakiaring"],
  brno: ["brno", "automotodrom brno"],
  nelson_ledesma: ["nelson ledesma", "cordoba"],
};

function normalizeTrackName(name: string): string {
  let normalized = name.toLowerCase();
  normalized = normalized.replace(/[_\-.]/g, " ");
  normalized = normalized.replace(/\s+/g, " ").trim();
  normalized = normalized.replace(/circuit|track|speedway|international|raceway|autodromo|automotodrom/gi, "");
  normalized = normalized.replace(/\s+/g, " ").trim();
  
  return normalized;
}

function getCanonicalName(normalizedName: string): string | null {
  for (const [canonical, aliases] of Object.entries(TRACK_ALIASES)) {
    if (aliases.some((alias) => normalizedName.includes(alias))) {
      return canonical;
    }
  }
  return null;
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

export function matchRace(
  parsedTrack: string,
  parsedRaceNumber: number,
  events: EventWithRaces[]
): RaceMatchResult | null {
  if (!events || events.length === 0) {
    return null;
  }
  
  const normalizedParsed = normalizeTrackName(parsedTrack);
  const parsedCanonical = getCanonicalName(normalizedParsed);
  
  const scoredEvents: Array<{
    event: EventWithRaces;
    race: EventWithRaces["races"][0] | null;
    score: number;
    matchType: "exact" | "fuzzy" | "fallback";
  }> = [];
  
  for (const event of events) {
    const normalizedEvent = normalizeTrackName(event.trackName);
    const eventCanonical = getCanonicalName(normalizedEvent);
    
    let trackScore = 0;
    let matchType: "exact" | "fuzzy" | "fallback" = "fallback";
    
    if (normalizedEvent === normalizedParsed || event.trackName.toLowerCase() === parsedTrack.toLowerCase()) {
      trackScore = 1.0;
      matchType = "exact";
    } else if (parsedCanonical && eventCanonical && parsedCanonical === eventCanonical) {
      trackScore = 0.95;
      matchType = "exact";
    } else if (normalizedEvent.includes(normalizedParsed) || normalizedParsed.includes(normalizedEvent)) {
      trackScore = 0.85;
      matchType = "fuzzy";
    } else {
      const similarity = similarityScore(normalizedParsed, normalizedEvent);
      if (similarity > 0.5) {
        trackScore = similarity * 0.75;
        matchType = "fuzzy";
      } else {
        trackScore = 0.1;
        matchType = "fallback";
      }
    }
    
    const matchingRace = event.races.find((r) => r.raceNumber === parsedRaceNumber);
    const raceBonus = matchingRace ? 0.15 : 0;
    const totalScore = trackScore + raceBonus;
    
    scoredEvents.push({
      event,
      race: matchingRace ?? null,
      score: totalScore,
      matchType,
    });
  }
  
  scoredEvents.sort((a, b) => b.score - a.score);
  
  const best = scoredEvents[0];
  if (!best || best.score < 0.3) {
    return null;
  }
  
  return {
    eventId: best.event._id,
    raceId: best.race?._id ?? null,
    trackName: best.event.trackName,
    raceNumber: best.race?.raceNumber ?? parsedRaceNumber,
    confidence: best.score,
    matchType: best.matchType,
  };
}

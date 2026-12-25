const DIRECTORY_URL = "https://iith.ac.in/people/faculty/";
const TIMEOUT_MS = 15_000;

export type FacultyProfile = { name: string; url: string };

/** Every faculty card on the institute directory: its name and profile link. */
export function parseFacultyDirectory(html: string): FacultyProfile[] {
  const out = new Map<string, FacultyProfile>();
  const re = /<h5[^>]*>\s*<a\s+href="([^"]+)"[^>]*>\s*([^<]+?)\s*<\/a>/g;
  for (const m of html.matchAll(re)) {
    const name = decodeEntities(m[2]).replace(/\s+/g, " ").trim();
    let url: string;
    try {
      url = new URL(m[1], DIRECTORY_URL).toString();
    } catch {
      continue;
    }
    // Some cards link to a placeholder such as /inst//; those have no profile of their own.
    if (!name || /\/\/$/.test(url)) continue;
    // Key by URL (not name) so homonyms in different departments both survive for ambiguity detection.
    if (!out.has(url)) out.set(url, { name, url });
  }
  return [...out.values()];
}

export async function loadFacultyDirectory(): Promise<FacultyProfile[]> {
  const res = await fetch(DIRECTORY_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Faculty directory returned ${res.status}`);
  return parseFacultyDirectory(await res.text());
}

const TITLES = new Set(["dr", "prof", "professor", "mr", "mrs", "ms", "shri", "smt", "padma", "bhushan"]);

function splitName(name: string): { words: string[]; initials: string[] } {
  const parts = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0 && !TITLES.has(t));
  return {
    words: parts.filter((t) => t.length > 1),
    initials: parts.filter((t) => t.length === 1),
  };
}

function initialsMatchWords(initials: string[], unmatched: string[]): boolean {
  if (initials.length === 0 || unmatched.length === 0) return false;
  const joined = initials.join("");
  if (unmatched.includes(joined)) return true;
  // Every initial letter must match the start of a distinct unmatched word.
  const used = new Set<number>();
  return initials.every((ch) => {
    const idx = unmatched.findIndex((w, i) => !used.has(i) && w.startsWith(ch));
    if (idx < 0) return false;
    used.add(idx);
    return true;
  });
}

/**
 * The directory entry for an instructor name as Disha writes it. Every word of the
 * shorter name must appear in the longer one (or single-word + initials must match the
 * remaining words), and exactly one entry may match.
 */
export function findFaculty(name: string, directory: FacultyProfile[]): FacultyProfile | undefined {
  const want = splitName(name);
  if (want.words.length === 0) return undefined;
  const matches = directory.filter((f) => {
    const have = splitName(f.name);
    if (have.words.length === 0) return false;
    const [short, long] = want.words.length <= have.words.length ? [want, have] : [have, want];
    if (!short.words.every((t) => long.words.includes(t))) return false;
    if (short.words.length >= Math.min(2, long.words.length)) return true;
    // Allow 1-word directory entries with initials ("Maheswaran R.", "G V V Sharma", "Aravind N.R.")
    // to match full names ("Maheswaran Rathinasamy", "GVV Sharma", "NR Aravind").
    const unmatched = long.words.filter((t) => !short.words.includes(t));
    return initialsMatchWords(short.initials, unmatched);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export const facultyDirectoryUrl = DIRECTORY_URL;

export function scholarSearchUrl(name: string): string {
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(`"${name}" IIT Hyderabad`)}`;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

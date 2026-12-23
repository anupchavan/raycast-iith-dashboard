const DIRECTORY_URL = "https://iith.ac.in/people/faculty/";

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
    if (!out.has(name)) out.set(name, { name, url });
  }
  return [...out.values()];
}

export async function loadFacultyDirectory(): Promise<FacultyProfile[]> {
  const res = await fetch(DIRECTORY_URL);
  if (!res.ok) throw new Error(`Faculty directory returned ${res.status}`);
  return parseFacultyDirectory(await res.text());
}

const TITLES = new Set(["dr", "prof", "professor", "mr", "mrs", "ms", "shri", "smt", "padma", "bhushan"]);

function tokens(name: string): string[] {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !TITLES.has(t));
}

/**
 * The directory entry for an instructor name as Disha writes it. Every word of the
 * shorter name must appear in the longer one, and exactly one entry may match.
 */
export function findFaculty(name: string, directory: FacultyProfile[]): FacultyProfile | undefined {
  const want = tokens(name);
  if (want.length === 0) return undefined;
  const matches = directory.filter((f) => {
    const have = tokens(f.name);
    if (have.length === 0) return false;
    const [short, long] = want.length <= have.length ? [want, have] : [have, want];
    return short.length >= Math.min(2, long.length) && short.every((t) => long.includes(t));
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
    .replace(/&nbsp;/g, " ");
}

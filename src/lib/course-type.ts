// Groups Disha's course types into the families the academic summary totals credits by.
const FAMILIES: { match: RegExp; family: string }[] = [
  { match: /free elective/i, family: "Free Electives" },
  { match: /liberal arts|creative arts/i, family: "Liberal & Creative Arts" },
  { match: /basic (sciences|engineering)/i, family: "Basic Sciences & Engineering" },
  { match: /elective/i, family: "Departmental Electives" },
  { match: /core|laboratory|thesis|project|seminar/i, family: "Core & Projects" },
];

/** One short form for every screen: "Departmental Elective" reads "Dept. Elective" wherever a type shows. */
export const shortType = (type: string) => type.replace(/\bDepartmental\b/g, "Dept.");

/** Disha's name for the kind of course ("Dept. Elective") and its summary family. */
export function courseType(type: string | null | undefined): { label?: string; family: string } {
  const full = (type ?? "").trim() || undefined;
  const label = full && shortType(full);
  const hit = full ? FAMILIES.find((f) => f.match.test(full)) : undefined;
  return { label, family: hit?.family ?? (full || "Other") };
}

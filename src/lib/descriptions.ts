import { environment } from "@raycast/api";
import { readFileSync } from "fs";
import { join } from "path";

export type CourseDescription = { text: string; source: string };

let loaded: Record<string, CourseDescription> | undefined;

/** The short description bundled for a course code, from the institute's own course pages. */
export function courseDescription(code: string | null | undefined): CourseDescription | undefined {
  if (!code) return undefined;
  if (!loaded) {
    try {
      loaded = JSON.parse(readFileSync(join(environment.assetsPath, "course-descriptions.json"), "utf8"));
    } catch {
      loaded = {};
    }
  }
  const d = loaded?.[code.replace(/\s+/g, "").toUpperCase()];
  return d?.text?.trim() ? d : undefined;
}

/** The description as Markdown: the paragraph, then a small link to where it came from. */
export function descriptionMarkdown(code: string | null | undefined): string | undefined {
  const d = courseDescription(code);
  if (!d) return undefined;
  const host = (() => {
    try {
      return new URL(d.source).hostname.replace(/^www\./, "");
    } catch {
      return undefined;
    }
  })();
  // Some source entries stop mid-list (the PDF itself ends ID1050 at "computer vision,"), so say there is more.
  const text = d.text.trim().replace(/\s*[,;:\-–]$/, "…");
  return host ? `${text}\n\n[Source: ${host}](${d.source})` : text;
}

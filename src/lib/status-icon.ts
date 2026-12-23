import { Image, List } from "@raycast/api";

export type ClassStatus = "now" | "next" | "scheduled" | "ended";

/**
 * The status circle Raycast's own My Schedule draws: a 1.5 pt ring in the colour with the same
 * colour at about 18 % inside. Shipped as SVG assets with light and dark variants.
 */
export function statusCircle(status: ClassStatus): Image.ImageLike {
  return { source: { light: `status-${status}-light.svg`, dark: `status-${status}-dark.svg` } };
}

const TYPE_KEYS: Record<string, string> = {
  "Core & Projects": "core",
  "Departmental Electives": "de",
  "Free Electives": "free",
  "Liberal & Creative Arts": "arts",
  "Basic Sciences & Engineering": "science",
};

/**
 * The same circle coloured by the course's type family, so a row's colour says what kind of course it
 * is. Ended classes and courses of no known family keep the grey circle.
 */
export function typeCircle(family: string | undefined, ended: boolean): Image.ImageLike {
  const key = family ? TYPE_KEYS[family] : undefined;
  if (ended || !key) return statusCircle(ended ? "ended" : "scheduled");
  return { source: { light: `type-${key}-light.svg`, dark: `type-${key}-dark.svg` } };
}

/** Disha's own name for the course type, written beside the circle as every other screen writes it. */
export function typeTag(label: string | undefined): List.Item.Accessory {
  return label ? { text: label } : { text: "" };
}

type DishRule = {
  pattern: RegExp;
  file: string;
  isDrink?: boolean;
};

// Most specific first. Word boundaries prevent false matches such as "Kanda Poha" -> "anda",
// "Veg Jaipuri" -> "puri", or "Steamed Rice" -> "tea".
const DISH_IMAGE_RULES: DishRule[] = [
  { pattern: /\bbiryani\b/i, file: "biryani.jpg" },
  { pattern: /\bpaneer\b/i, file: "paneer.jpg" },
  { pattern: /\bchicken\b/i, file: "chicken-curry.jpg" },
  { pattern: /\b(eggs?|anda)\b/i, file: "egg-curry.jpg" },
  { pattern: /\b(chole|chana|rajma|lobia|kabuli)\b/i, file: "chole.jpg" },
  { pattern: /\b(dal|pappu|lentils?)\b/i, file: "dal.jpg" },
  { pattern: /\b(dosas?|uttapp?am|idlis?|vadas?|pongal)\b/i, file: "dosa.jpg" },
  { pattern: /\b(parathas?|puris?|bhaturas?|pooris?)\b/i, file: "puri.jpg" },
  { pattern: /\bpav\s+bhaji\b/i, file: "pav-bhaji.jpg" },
  { pattern: /\b(poha|upma)\b/i, file: "poha.jpg" },
  { pattern: /\b(fried\s+rice|pulav|pulao|manchurian)\b/i, file: "fried-rice.jpg" },
  { pattern: /\b(sambar|rasam|kulambu|charu|pulusu)\b/i, file: "sambar.jpg" },
  { pattern: /\b(jamun|jalebi|rasmalai|halwa|kheer|payasam)\b/i, file: "sweet.jpg" },
  {
    pattern: /\b(curry|masala|korma|kadhai|gravy|salan|sabzi|sabji|jaipuri|poriyal|fry|kadi|kadhi)\b/i,
    file: "sabzi.jpg",
  },
  { pattern: /\b(tea|coffee|milk)\b/i, file: "tea.jpg", isDrink: true },
];

export type DishImageMatch = {
  file: string;
  rank: number;
  isDrink: boolean;
};

/** Returns the first matching dish image rule and its priority rank, or undefined on no match. */
export function matchDishImage(name: string): DishImageMatch | undefined {
  const lower = name.toLowerCase();
  for (let i = 0; i < DISH_IMAGE_RULES.length; i++) {
    const rule = DISH_IMAGE_RULES[i];
    if (rule.pattern.test(lower)) {
      return { file: rule.file, rank: i, isDrink: Boolean(rule.isDrink) };
    }
  }
  return undefined;
}

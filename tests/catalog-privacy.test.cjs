const assert = require("node:assert/strict");
const test = require("node:test");
const catalog = require("../assets/course-descriptions.json");

test("bundled catalog excludes student identifiers, contact details and external document links", () => {
  for (const [code, entry] of Object.entries(catalog)) {
    // Report only the affected course so CI logs never echo the sensitive text.
    const sensitive = /@|\b[a-z]{2}\s*\d{2}\s*[a-z]{2,7}\s*\d{3,}\b|\d{10,}|testimonial|https?:\/\//i;
    assert.ok(!sensitive.test(entry.text), `Review course text for ${code}`);
    if (!entry.source) continue;
    const url = new URL(entry.source);
    assert.ok(url.protocol === "https:" && /(^|\.)iith\.ac\.in$/.test(url.hostname), `Review source for ${code}`);
    assert.ok(!url.username && !url.password && !url.search && !url.hash, `Review URL for ${code}`);
  }
});

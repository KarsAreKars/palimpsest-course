/** Generate the synthetic tiny-book.hpub fixture (a normal ZIP, renamed).
 *  Run: node fixtures/make-tiny-book.mjs  →  fixtures/tiny-book.hpub
 *  The output is checked in; regenerate only to change the fixture. */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { writeZip } = require("../dist/lib/zip.cjs");

/** Assemble a minimal valid 3-page PDF with correct xref offsets. */
function minimalPdf(pages) {
  const objects = [];
  const pageKids = [];
  const fontId = pages.length * 2 + 3; // last object
  for (let i = 0; i < pages.length; i++) {
    const pageId = i * 2 + 3;
    const contentId = pageId + 1;
    pageKids.push(`${pageId} 0 R`);
    objects[pageId - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    const stream = `BT /F1 12 Tf 10 100 Td (${pages[i]}) Tj ET`;
    objects[contentId - 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  }
  objects[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[1] = `<< /Type /Pages /Kids [${pageKids.join(" ")}] /Count ${pages.length} >>`;
  objects[fontId - 1] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

  let out = "%PDF-1.4\n";
  const offsets = [];
  for (let id = 1; id <= objects.length; id++) {
    offsets[id] = Buffer.byteLength(out, "latin1");
    out += `${id} 0 obj\n${objects[id - 1]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= objects.length; id++) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const content = [
  "# Tiny Book",
  "## Section 1: The Claim",
  "Alpha beta gamma. Delta epsilon zeta.",
  "## Section 2: The Method",
  "Eta theta iota. Kappa lambda mu.",
  "## Section 3: The Consequence",
  "Nu xi omicron. Pi rho sigma.",
  "",
].join("\n");

const lines = content.split("\n");
let offset = 0;
const sectionStarts = {};
for (const line of lines) {
  if (line.startsWith("## ")) sectionStarts[line] = offset;
  offset += line.length + 1;
}
const end = content.length;
const alignment = [
  { page: 1, md_char_start: 0, md_char_end: sectionStarts["## Section 2: The Method"], confidence: 0.95, method: "anchored", blocks: [] },
  { page: 2, md_char_start: sectionStarts["## Section 2: The Method"], md_char_end: sectionStarts["## Section 3: The Consequence"], confidence: 0.95, method: "anchored", blocks: [] },
  { page: 3, md_char_start: sectionStarts["## Section 3: The Consequence"], md_char_end: end, confidence: 0.95, method: "anchored", blocks: [] },
];

const manifest = {
  format: "hpub/0.1",
  title: "Tiny Book",
  view_layer: "book.pdf",
  text_layer: "content.md",
  page_count: 3,
  alignment,
  gate: { anchored: 3, anchored_fraction: 1.0, equation_regions: [], md_math_spans: [], containment: true },
};

const misconceptions = [
  {
    conceptSlug: "section-1-the-claim",
    hypothesisId: "tiny:opens-with-beta",
    statement: "believes the book opens with beta rather than alpha",
    pattern: "\\bbeta\\b",
  },
];

const hpub = writeZip({
  "book.pdf": minimalPdf(["Page 1", "Page 2", "Page 3"]),
  "content.md": Buffer.from(content, "utf8"),
  "manifest.json": Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
  "misconceptions.json": Buffer.from(JSON.stringify(misconceptions, null, 2), "utf8"),
});

const target = path.join(import.meta.dirname, "tiny-book.hpub");
fs.writeFileSync(target, hpub);
console.log(`wrote ${target} (${hpub.length} bytes)`);

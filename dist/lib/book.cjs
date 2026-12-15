/** Book reading: sections from content.md headings, page spans, passages.
 *  Lexical/page retrieval only — no embeddings, no vector DB. */

const fs = require("node:fs");
const path = require("node:path");

/** Split content.md into sections at "## " headings. The "# " title (if any)
 *  is book metadata, not a section. A book with no "## " headings yields one
 *  whole-book section (coarse but correct). */
function sectionIndex(content) {
  const lines = content.split("\n");
  const sections = [];
  let current = null;
  let offset = 0;
  for (const line of lines) {
    const isSection = line.startsWith("## ");
    const isTitle = line.startsWith("# ") && !line.startsWith("## ");
    if (isSection || (!current && !isTitle)) {
      if (current) current.md_char_end = offset;
      current = {
        id: "",
        heading: isSection ? line.slice(3).trim() : "The book",
        md_char_start: isSection ? offset : 0,
        md_char_end: content.length,
      };
      current.id = sectionId(current.heading);
      sections.push(current);
    }
    offset += line.length + 1;
  }
  if (sections.length === 0) {
    sections.push({ id: "the-book", heading: "The book", md_char_start: 0, md_char_end: content.length });
  }
  for (const section of sections) {
    section.pages = [];
    section.body = content.slice(section.md_char_start, section.md_char_end).trim();
  }
  // A title/copyright block is packaging, not the first lesson. Prefer the
  // first numbered chapter/subsection when one exists; otherwise retain the
  // first non-copyright section. Front matter stays in content.md and the
  // citation whitelist, but is never a route stop by default.
  const substantiveStart = sections.findIndex((section) =>
    /^(?:chapter\s+\d+\b|\d+(?:\.\d+)+\s|introduction\b)/i.test(
      section.heading.replace(/[*_`]/g, "").trim(),
    ),
  );
  if (substantiveStart > 0) return sections.slice(substantiveStart);
  const teachable = sections.length > 1
    ? sections.filter((section, index) => !(index === 0 && /copyright|all rights reserved|published by|isbn/i.test(section.body) && !/chapter\s+\d+/i.test(section.heading)))
    : sections;
  return teachable.length ? teachable : sections;
}

function sectionId(heading) {
  const slug = heading.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "section";
}

/** Load an unpacked book directory: { bookHash?, title, content, manifest, sections }. */
function isAnchoredSpan(span) {
  return (
    Number.isFinite(span.md_char_start) &&
    Number.isFinite(span.md_char_end) &&
    span.md_char_end >= span.md_char_start
  );
}

function loadBook(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const content = fs.readFileSync(path.join(dir, "content.md"), "utf8");
  const sections = sectionIndex(content);
  for (const section of sections) {
    for (const span of manifest.alignment.filter(isAnchoredSpan)) {
      // A section belongs to every page its span intersects.
      if (span.md_char_start < section.md_char_end && span.md_char_end > section.md_char_start) {
        section.pages.push(span.page);
      }
    }
  }
  return { title: manifest.title, content, manifest, sections };
}

/** Pages intersecting an md char range (an anchor whitelist check). */
function pagesForRange(manifest, start, end) {
  const pages = [];
  for (const span of manifest.alignment.filter(isAnchoredSpan)) {
    if (span.md_char_start < end && span.md_char_end > start) pages.push(span.page);
  }
  return pages;
}

/** The anchor whitelist: every valid (page, md_char_start, md_char_end) span. */
function anchorWhitelist(book) {
  return book.manifest.alignment.filter(isAnchoredSpan).map((span) => ({
    page: span.page,
    md_char_start: span.md_char_start,
    md_char_end: span.md_char_end,
  }));
}

function anchorInWhitelist(book, anchor) {
  if (!anchor || typeof anchor !== "object") return false;
  return book.manifest.alignment.filter(isAnchoredSpan).some((span) =>
    span.page === anchor.page &&
    span.md_char_start === anchor.md_char_start &&
    span.md_char_end === anchor.md_char_end);
}

/** The passage text at a whitelisted anchor (for teacher-quoted counterexamples). */
function passage(book, anchor) {
  if (!anchorInWhitelist(book, anchor)) return null;
  return {
    text: book.content.slice(anchor.md_char_start, anchor.md_char_end).trim(),
    pages: pagesForRange(book.manifest, anchor.md_char_start, anchor.md_char_end),
  };
}

module.exports = { sectionIndex, sectionId, loadBook, pagesForRange, anchorWhitelist, anchorInWhitelist, passage };

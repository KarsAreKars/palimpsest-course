/** hpub validation, unpacking, and book identity.
 *  An hpub is a ZIP with a PDF view layer, a Markdown text layer, and a
 *  page-alignment manifest. Malformed packages are REFUSED, not degraded. */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { readZip } = require("./zip.cjs");

const REQUIRED_ENTRIES = ["book.pdf", "content.md", "manifest.json"];

class HpubError extends Error {
  constructor(message) { super(message); this.name = "HpubError"; }
}

/** Validate an in-memory hpub archive. Returns the parsed manifest.
 *  Throws HpubError with a clear message on any malformation. */
function validateHpub(files) {
  for (const entry of REQUIRED_ENTRIES) {
    if (!files[entry]) throw new HpubError(`Missing required hpub entry: ${entry}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(files["manifest.json"].toString("utf8"));
  } catch (error) {
    throw new HpubError(`manifest.json is not valid JSON: ${error.message}`);
  }
  if (typeof manifest !== "object" || manifest === null) throw new HpubError("manifest.json must be a JSON object");
  if (typeof manifest.title !== "string" || !manifest.title.trim()) throw new HpubError("manifest.json: title is required");
  if (typeof manifest.page_count !== "number" || !Number.isInteger(manifest.page_count) || manifest.page_count < 1)
    throw new HpubError("manifest.json: page_count must be a positive integer");
  if (!Array.isArray(manifest.alignment) || manifest.alignment.length === 0)
    throw new HpubError("manifest.json: alignment must be a non-empty array");

  let previousStart = -1;
  const seenPages = new Set();
  for (const span of manifest.alignment) {
    if (typeof span.page !== "number" || !Number.isFinite(span.page))
      throw new HpubError("manifest.json: alignment span is missing numeric page");
    if (span.page < 1 || span.page > manifest.page_count)
      throw new HpubError(`manifest.json: alignment page ${span.page} is outside 1..${manifest.page_count}`);
    if (seenPages.has(span.page)) throw new HpubError(`manifest.json: duplicate alignment for page ${span.page}`);
    seenPages.add(span.page);

    // A null/null span is a legitimate unanchored page (front matter, blanks,
    // a visual page with no text span) — not a malformed book. Mixed null/number
    // spans are still malformed. Only anchored spans enter monotonic checks.
    const unanchored =
      (span.md_char_start === null && span.md_char_end === null) ||
      (Number.isFinite(span.md_char_start) &&
        Number.isFinite(span.md_char_end) &&
        span.md_char_end < span.md_char_start);
    if (!unanchored) {
      for (const key of ["md_char_start", "md_char_end"]) {
        if (typeof span[key] !== "number" || !Number.isFinite(span[key]))
          throw new HpubError(`manifest.json: alignment span is missing numeric ${key}`);
      }
      if (span.md_char_start < previousStart)
        throw new HpubError(`manifest.json: alignment is not monotonic (page ${span.page} starts at ${span.md_char_start}, after ${previousStart})`);
      previousStart = span.md_char_start;
    }
  }
  // Spans use JavaScript string offsets, not UTF-8 byte counts (CJK-safe).
  const textLength = files["content.md"].toString("utf8").length;
  for (const span of manifest.alignment) {
    if (span.md_char_start === null && span.md_char_end === null) continue;
    if (span.md_char_end < span.md_char_start) continue; // quarantined visual/interpolated span
    if (span.md_char_end > textLength)
      throw new HpubError(`manifest.json: page ${span.page} span end ${span.md_char_end} exceeds content.md length ${textLength}`);
    if (span.md_char_end < span.md_char_start)
      throw new HpubError(`manifest.json: page ${span.page} span end precedes its start`);
  }
  const pdfHead = files["book.pdf"].subarray(0, 5).toString("latin1");
  if (pdfHead !== "%PDF-") throw new HpubError("book.pdf is not a PDF (%PDF- signature missing)");
  return manifest;
}

/** Book identity is the existing Palimpsest book hash: SHA-256 of book.pdf. */
function bookHashOf(pdfBytes) {
  return crypto.createHash("sha256").update(pdfBytes).digest("hex");
}

/** Validate an hpub archive buffer and unpack it into destDir atomically.
 *  Returns { bookHash, manifest }. On failure nothing is left in destDir. */
function unpackHpub(buffer, destDir) {
  let files;
  try {
    files = readZip(buffer);
  } catch (error) {
    throw new HpubError(`Not a readable hpub (ZIP) archive: ${error.message}`);
  }
  const manifest = validateHpub(files);
  const bookHash = bookHashOf(files["book.pdf"]);
  const staging = destDir + ".partial";
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    fs.mkdirSync(staging, { recursive: true });
    for (const name of Object.keys(files)) {
      const target = path.join(staging, ...name.split("/"));
      if (path.relative(staging, target).startsWith("..")) throw new HpubError(`Unsafe entry path in archive: ${name}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, files[name]);
    }
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.renameSync(staging, destDir);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return { bookHash, manifest };
}

/** Validate + unpack from a filesystem path. */
function unpackHpubFile(filePath, destDir) {
  return unpackHpub(fs.readFileSync(filePath), destDir);
}

module.exports = { REQUIRED_ENTRIES, HpubError, validateHpub, bookHashOf, unpackHpub, unpackHpubFile };

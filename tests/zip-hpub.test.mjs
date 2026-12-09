import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { readZip, writeZip, crc32 } = require("../dist/lib/zip.cjs");
const { validateHpub, unpackHpub, bookHashOf, HpubError } = require("../dist/lib/hpub.cjs");

const FIXTURE = path.resolve(import.meta.dirname, "../fixtures/tiny-book.hpub");

test("zip roundtrip: stored entries survive write + read with CRC checks", () => {
  const files = { "a.txt": Buffer.from("hello"), "dir/b.bin": Buffer.from([0, 1, 2, 255]) };
  const roundtripped = readZip(writeZip(files));
  assert.deepEqual(Object.keys(roundtripped).sort(), ["a.txt", "dir/b.bin"]);
  assert.equal(roundtripped["a.txt"].toString(), "hello");
  assert.deepEqual([...roundtripped["dir/b.bin"]], [0, 1, 2, 255]);
  assert.equal(typeof crc32(Buffer.from("hello")), "number");
});

test("fixture invariants: required entries, monotonic alignment, section pages, valid PDF", () => {
  const files = readZip(fs.readFileSync(FIXTURE));
  for (const entry of ["book.pdf", "content.md", "manifest.json"]) assert.ok(files[entry], `missing ${entry}`);
  const manifest = validateHpub(files);
  assert.equal(manifest.title, "Tiny Book");
  assert.equal(manifest.page_count, 3);
  const starts = manifest.alignment.map((s) => s.md_char_start);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] >= starts[i - 1], "alignment must be monotonic");
  const { sectionIndex, pagesForRange } = require("../dist/lib/book.cjs");
  const sections = sectionIndex(files["content.md"].toString("utf8"));
  assert.equal(sections.length, 3);
  for (const section of sections) {
    assert.ok(pagesForRange(manifest, section.md_char_start, section.md_char_end).length >= 1,
      `section ${section.heading} must intersect at least one page`);
  }
  assert.equal(files["book.pdf"].subarray(0, 5).toString("latin1"), "%PDF-");
});

test("unanchored null/null pages are legitimate and excluded from the anchor whitelist", () => {
  const files = readZip(fs.readFileSync(FIXTURE));
  const manifest = JSON.parse(files["manifest.json"].toString("utf8"));
  manifest.alignment.unshift({ page: 0, md_char_start: null, md_char_end: null });
  manifest.page_count += 1;
  manifest.alignment[0].page = 1;
  for (let i = 1; i < manifest.alignment.length; i++) manifest.alignment[i].page += 1;
  files["manifest.json"] = Buffer.from(JSON.stringify(manifest));
  const accepted = validateHpub(files);
  assert.equal(accepted.alignment[0].md_char_start, null);
  const { anchorWhitelist } = require("../dist/lib/book.cjs");
  const book = { manifest: accepted };
  assert.ok(anchorWhitelist(book).every((span) => Number.isFinite(span.md_char_start)));
});

test("mixed null/numeric spans remain malformed", () => {
  const files = readZip(fs.readFileSync(FIXTURE));
  const manifest = JSON.parse(files["manifest.json"].toString("utf8"));
  manifest.alignment[0].md_char_end = null;
  files["manifest.json"] = Buffer.from(JSON.stringify(manifest));
  assert.throws(() => validateHpub(files), /numeric md_char_end/);
});

const TADELIS = "/Users/krishsheladiya/Documents/kimi/workspace/test-books/tadelis-gametheory.hpub";
test("the real Tadelis hpub imports with legitimate unanchored pages", { skip: !fs.existsSync(TADELIS) }, () => {
  const manifest = validateHpub(readZip(fs.readFileSync(TADELIS)));
  assert.equal(manifest.page_count, 417);
  assert.equal(manifest.alignment.filter((span) => span.md_char_start === null).length, 7);
  const { anchorWhitelist } = require("../dist/lib/book.cjs");
  assert.ok(anchorWhitelist({ manifest }).every((span) => Number.isFinite(span.md_char_start)));
});

test("malformed packages are refused, not degraded: missing manifest.json", () => {
  const files = readZip(fs.readFileSync(FIXTURE));
  delete files["manifest.json"];
  assert.throws(() => validateHpub(files), (error) => error instanceof HpubError && /manifest\.json/.test(error.message));
});

test("malformed packages are refused: non-monotonic alignment", () => {
  const files = readZip(fs.readFileSync(FIXTURE));
  const manifest = JSON.parse(files["manifest.json"].toString("utf8"));
  [manifest.alignment[0].md_char_start, manifest.alignment[1].md_char_start] =
    [manifest.alignment[1].md_char_start, manifest.alignment[0].md_char_start];
  files["manifest.json"] = Buffer.from(JSON.stringify(manifest));
  assert.throws(() => validateHpub(files), /monotonic/);
});

test("malformed packages are refused: span beyond content length", () => {
  const files = readZip(fs.readFileSync(FIXTURE));
  const manifest = JSON.parse(files["manifest.json"].toString("utf8"));
  manifest.alignment[2].md_char_end = 999999;
  files["manifest.json"] = Buffer.from(JSON.stringify(manifest));
  assert.throws(() => validateHpub(files), /exceeds content\.md length/);
});

test("malformed packages are refused: not a zip at all", () => {
  assert.throws(() => unpackHpub(Buffer.from("definitely not a zip"), path.join(fs.mkdtempSync("/tmp/"), "book")),
    /ZIP/);
});

test("unpack is atomic: a failed validation leaves no partial book dir", () => {
  const dir = fs.mkdtempSync(path.join("/tmp/", "pc-unpack-"));
  const files = readZip(fs.readFileSync(FIXTURE));
  delete files["book.pdf"];
  const bad = writeZip(files);
  assert.throws(() => unpackHpub(bad, path.join(dir, "books", "x")));
  assert.equal(fs.existsSync(path.join(dir, "books", "x")), false);
  assert.equal(fs.existsSync(path.join(dir, "books", "x.partial")), false);
});

test("book identity is the SHA-256 of book.pdf", () => {
  const files = readZip(fs.readFileSync(FIXTURE));
  const hash = bookHashOf(files["book.pdf"]);
  assert.match(hash, /^[0-9a-f]{64}$/);
});

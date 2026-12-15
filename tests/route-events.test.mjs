import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createState, importBuffer } = require("../dist/lib/handlers.cjs");
const { readEvents, appendEvent, foldEvents, rebuildLedger } = require("../dist/lib/events.cjs");
const { buildRoute, firstUnfinished } = require("../dist/lib/route.cjs");
const { sectionIndex } = require("../dist/lib/book.cjs");
const FIXTURE = path.resolve(import.meta.dirname, "../fixtures/tiny-book.hpub");

function fixtureState(t) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "pc-data-"));
  t.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
  const ctx = { dataDirectory, cleanup() {}, handle() {}, learning: { getSession: () => null } };
  return { state: createState(ctx), dataDirectory };
}

test("title and copyright front matter is not the first teachable route stop", () => {
  const content = [
    "# Game Theory",
    "## Game Theory An Introduction",
    "Copyright © 2013 by Princeton University Press. Published by Princeton University Press.",
    "## Chapter 1 The Single-Person Decision Problem",
    "A decision problem has feasible actions and preferences over their consequences.",
  ].join("\n");
  const sections = sectionIndex(content);
  assert.deepEqual(sections.map((section) => section.heading), ["Chapter 1 The Single-Person Decision Problem"]);
  assert.match(sections[0].body, /feasible actions/);
});

test("numbered chapters win over title, contents, foreword, and abbreviations", () => {
  const content = [
    "# Mathematics for Machine Learning",
    "## Marc Peter Deisenroth A. Aldo Faisal Cheng Soon Ong",
    "## Contents",
    "## Foreword",
    "## Table of Abbreviations and Acronyms",
    "## 1.1 Finding Words for Intuitions",
    "The opening definition of the field and its mathematical language.",
  ].join("\n");
  const sections = sectionIndex(content);
  assert.equal(sections[0].heading, "1.1 Finding Words for Intuitions");
});

test("import builds the TOC-ordered route; first unfinished is section 1", (t) => {
  const { state } = fixtureState(t);
  const buffer = fs.readFileSync(FIXTURE);
  const imported = importBuffer(state, buffer, "tiny-book.hpub");
  assert.equal(imported.title, "Tiny Book");
  assert.equal(imported.sectionCount, 3);
  const book = state.currentBook();
  const ledger = state.ledger();
  const route = buildRoute(book, ledger);
  assert.deepEqual(route.map((row) => row.heading), ["Section 1: The Claim", "Section 2: The Method", "Section 3: The Consequence"]);
  assert.ok(route.every((row) => row.status === "unfinished"));
  assert.equal(firstUnfinished(book, ledger).sectionId, "section-1-the-claim");
  assert.deepEqual(
    fs.readdirSync(path.join(state.p.books, imported.bookHash)).sort(),
    ["book.pdf", "content.md", "manifest.json", "misconceptions.json"],
  );
});

test("skip is recorded and undoable; the event stream stays the source of truth", (t) => {
  const { state } = fixtureState(t);
  importBuffer(state, fs.readFileSync(FIXTURE), "tiny-book.hpub");
  const book = state.currentBook();
  const { skipId } = (() => {
    appendEvent(state.p.events, state.currentBookHash(), "route.skip", { sectionId: "section-2-the-method", reason: "smart skip", skipId: "skip-1" });
    return { skipId: "skip-1" };
  })();
  let route = buildRoute(book, state.ledger());
  assert.equal(route[1].status, "skipped");
  appendEvent(state.p.events, state.currentBookHash(), "route.skip_undone", { skipId });
  route = buildRoute(book, state.ledger());
  assert.equal(route[1].status, "unfinished");
});

test("event ids are stable and idempotent: same content appends once", (t) => {
  const { state } = fixtureState(t);
  const imported = importBuffer(state, fs.readFileSync(FIXTURE), "tiny-book.hpub");
  const again = importBuffer(state, fs.readFileSync(FIXTURE), "tiny-book.hpub");
  assert.equal(again.bookHash, imported.bookHash);
  const events = readEvents(state.p.events);
  assert.equal(events.filter((e) => e.type === "book.imported").length, 1, "re-import of the same content must dedupe");
  assert.ok(events.every((e) => typeof e.id === "string" && e.id.length > 20));
});

test("foldEvents is a pure rebuild: kill and restart reproduces the identical ledger", (t) => {
  const { state, dataDirectory } = fixtureState(t);
  importBuffer(state, fs.readFileSync(FIXTURE), "tiny-book.hpub");
  appendEvent(state.p.events, state.currentBookHash(), "lesson.attempt", {
    conceptSlug: "section-1-the-claim", sectionId: "section-1-the-claim",
    answer: "beta", confidence: "sure", matchedHypothesisId: "tiny:opens-with-beta",
    highConfidenceError: true, correct: false,
  });
  const first = rebuildLedger(state.p.events, state.p.ledger);
  // Simulate a restart: fresh state over the same data directory.
  const ctx = { dataDirectory, cleanup() {}, handle() {}, learning: { getSession: () => null } };
  const restarted = createState(ctx).ledger();
  assert.deepEqual(restarted, first);
  const replayed = foldEvents(readEvents(state.p.events));
  assert.deepEqual(replayed, first, "foldEvents(readEvents) must equal the written ledger");
});

test("attempt folding defaults legacy checks and preserves unknown transfer correctness", () => {
  const legacy = foldEvents([{
    id: "book:legacy", bookHash: "book", type: "lesson.attempt", at: "2026-12-14T00:00:00Z",
    payload: { conceptSlug: "c1", sectionId: "s1", answer: "current model", confidence: "sure" },
  }]);
  assert.equal(legacy.attempts[0].checkKind, "recognition");
  assert.equal(legacy.attempts[0].support, "unaided");
  assert.equal(legacy.attempts[0].correct, null);
  const transfer = foldEvents([{
    id: "book:transfer", bookHash: "book", type: "lesson.attempt", at: "2026-12-14T00:01:00Z",
    payload: { conceptSlug: "c1", sectionId: "s1", answer: "new application", confidence: "sure", checkKind: "transfer", support: "unaided", correct: null },
  }]);
  assert.equal(transfer.attempts[0].checkKind, "transfer");
  assert.equal(transfer.attempts[0].support, "unaided");
  assert.equal(transfer.attempts[0].correct, null);
});

test("discovery scans a configured folder and imports unread hpub files; absent folder is a clear miss", (t) => {
  const { state } = fixtureState(t);
  const { discoverPalimpsest } = require("../dist/lib/handlers.cjs");
  const empty = discoverPalimpsest(state, path.join(os.tmpdir(), "no-such-palimpsest-folder-xyz"));
  assert.equal(empty.found, false);
  assert.match(empty.reason, /folder not found/);
  const library = fs.mkdtempSync(path.join(os.tmpdir(), "pc-library-"));
  t.after(() => fs.rmSync(library, { recursive: true, force: true }));
  fs.copyFileSync(FIXTURE, path.join(library, "tiny-book.hpub"));
  const found = discoverPalimpsest(state, library);
  assert.equal(found.found, true);
  assert.equal(found.imported.title, "Tiny Book");
  const again = discoverPalimpsest(state, library);
  assert.equal(again.found, false, "an already-imported book must not re-import");
  assert.match(again.reason, /already imported/);
});

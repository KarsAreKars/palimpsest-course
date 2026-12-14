import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { sourceLink, pageCfiPlaceholder } from "../dist/main.js";
const require = createRequire(import.meta.url);
const { diagnose, auditProcessLanguage, TRAIT_WORDS } = require("../dist/lib/diagnose.cjs");

function ledgerWithHypothesis() {
  return {
    version: 1,
    hypotheses: {
      "section-1-the-claim": [{
        hypothesisId: "tiny:opens-with-beta",
        statement: "believes the book opens with beta rather than alpha",
        pattern: "\\bbeta\\b",
        confidence: "candidate",
        provenance: "derived",
        events: ["e1"],
      }],
    },
    attempts: [], capabilities: [], skips: [], sessionsEnded: [], books: {},
  };
}

const input = { conceptSlug: "section-1-the-claim", sectionId: "section-1-the-claim", anchor: { page: 1, md_char_start: 0, md_char_end: 90 } };

test("a wrong answer matching a seeded hypothesis is named, with page evidence", () => {
  const grading = diagnose(ledgerWithHypothesis(), input, { answer: "It opens with beta.", confidence: "sure" });
  assert.equal(grading.matchedHypothesisId, "tiny:opens-with-beta");
  assert.equal(grading.confidence, "sure");
  assert.equal(grading.highConfidenceError, true);
  assert.deepEqual(grading.anchor, input.anchor);
  assert.equal(grading.fallback, false);
});

test("a non-matching answer honestly falls back instead of inventing a diagnosis", () => {
  const grading = diagnose(ledgerWithHypothesis(), input, { answer: "It opens with alpha.", confidence: "think-so" });
  assert.equal(grading.matchedHypothesisId, null);
  assert.equal(grading.fallback, true);
  assert.equal(grading.highConfidenceError, false);
});

test("guessing confidence is carried verbatim into grading", () => {
  const grading = diagnose(ledgerWithHypothesis(), input, { answer: "beta?", confidence: "guessing" });
  assert.equal(grading.confidence, "guessing");
  assert.equal(grading.matchedHypothesisId, "tiny:opens-with-beta");
  assert.equal(grading.highConfidenceError, false, "only a SURE wrong answer is a high-confidence error");
});

test("recognition is the legacy default; fresh transfer retains its unaided semantics", () => {
  const recognition = diagnose(ledgerWithHypothesis(), input, { answer: "It opens with alpha.", confidence: "think-so" });
  assert.equal(recognition.checkKind, "recognition");
  assert.equal(recognition.support, "unaided");
  const transfer = diagnose(
    ledgerWithHypothesis(),
    { ...input, checkKind: "transfer", support: "unaided" },
    { answer: "A new example opens with alpha.", confidence: "sure" },
  );
  assert.equal(transfer.checkKind, "transfer");
  assert.equal(transfer.support, "unaided");
  assert.equal(transfer.matchedHypothesisId, null);
  assert.equal(transfer.capability, undefined, "diagnosis never promotes an answer to capability");
});

test("identity-safe audit: trait language is rejected, process language passes", () => {
  assert.equal(auditProcessLanguage("This concept isn't stable yet — let's look at the page."), true);
  assert.equal(auditProcessLanguage("you are bad at this"), false);
  assert.ok(TRAIT_WORDS.test("you're bad at this"));
});

test("source-page deep link builder: readest scheme, book hash, page anchor", () => {
  const link = sourceLink("abc123", { page: 2, md_char_start: 90, md_char_end: 178 });
  assert.equal(link, "readest://book/abc123?page=2");
  assert.equal(sourceLink("abc123", 3), "readest://book/abc123?page=3");
  assert.throws(() => sourceLink("abc123", 0), /page/);
  assert.throws(() => sourceLink("", 1), /bookHash/);
  assert.match(pageCfiPlaceholder(2), /page\/2/);
});

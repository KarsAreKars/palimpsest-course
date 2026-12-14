/** Deterministic misconception diagnosis — pure functions, no LLM.
 *  A wrong answer is matched against the seeded misconception hypotheses for
 *  the concept. A match names the wrong reading with its page evidence; no
 *  match honestly falls back (the teacher gives a one-corner hint instead).
 *  The plugin returns evidence, never verdicts on the person. */

/** Load live hypotheses for a concept from a folded ledger. */
function hypothesesFor(ledger, conceptSlug) {
  return (ledger.hypotheses?.[conceptSlug] ?? []).map((h) => ({
    hypothesisId: h.hypothesisId,
    statement: h.statement,
    pattern: h.pattern ?? "",
    confidence: h.confidence,
  }));
}

/** True when the answer expresses the wrong reading named by the hypothesis.
 *  Patterns are per-book, seeded at import (labelled `derived` — they name a
 *  plausible wrong model, never a quote from the book). */
function matchesHypothesis(hypothesis, answerText) {
  const pattern = hypothesis?.pattern;
  if (typeof pattern !== "string" || !pattern) return false;
  try {
    return new RegExp(pattern, "i").test(answerText);
  } catch {
    return false;
  }
}

/** diagnose(input, answer): sync, finite JSON. Runs after validation and
 *  before the host saves the envelope. */
function diagnose(ledger, input, answer) {
  const conceptSlug = input?.conceptSlug;
  const answerText = typeof answer?.answer === "string" ? answer.answer : "";
  const confidence = answer?.confidence === "sure" || answer?.confidence === "think-so" || answer?.confidence === "guessing"
    ? answer.confidence
    : "unspecified";
  const hypotheses = hypothesesFor(ledger, conceptSlug);
  const matched = hypotheses.find((h) => matchesHypothesis(h, answerText));
  const matchedHypothesisId = matched ? matched.hypothesisId : null;
  return {
    matchedHypothesisId,
    confidence,
    conceptSlug: conceptSlug ?? null,
    checkKind: input?.checkKind ?? "recognition",
    support: input?.support ?? "unaided",
    anchor: input?.anchor ?? null,
    highConfidenceError: confidence === "sure" && matchedHypothesisId !== null,
    fallback: matchedHypothesisId === null,
  };
}

/** Identity-safe audit: professor-visible strings must never carry trait
 *  language, scores, comparison, or shame. Process-language only. */
const TRAIT_WORDS = /\b(you are bad|you'?re bad|stupid|lazy|slow learner|weak at|not smart|failing|behind everyone|worst|terrible at)\b/i;

function auditProcessLanguage(text) {
  return typeof text === "string" && !TRAIT_WORDS.test(text);
}

module.exports = { hypothesesFor, matchesHypothesis, diagnose, auditProcessLanguage, TRAIT_WORDS };

/** TOC-ordered course route with undoable smart skips. Route state is the
 *  plugin's own (data/route.json is a cache; the event stream is the truth).
 *  A skip is a RECOMMENDATION recorded for the learner; the host's
 *  progression policy decides advancement — this module never writes host
 *  state and never imposes an exit rule. */

const { sectionId } = require("./book.cjs");

/** Which concepts does a section cover? v1: the section itself is the unit. */
function conceptSlugFor(section) {
  return section.id;
}

/** A section is settled when evidence says the learner can already do it. */
function isSettled(ledger, section) {
  const slug = conceptSlugFor(section);
  return ledger.attempts.some((a) => a.conceptSlug === slug && a.correct) ||
    ledger.capabilities.some((c) => c.conceptSlug === slug);
}

/** Build the TOC-ordered route: one row per section, in book order. */
function buildRoute(book, ledger) {
  return book.sections.map((section, index) => {
    const skipped = ledger.skips.find((s) => s.sectionId === section.id && !s.undone) ?? null;
    const settled = isSettled(ledger, section);
    return {
      index,
      sectionId: section.id,
      heading: section.heading,
      md_char_start: section.md_char_start,
      md_char_end: section.md_char_end,
      pages: section.pages,
      status: skipped ? "skipped" : settled ? "settled" : "unfinished",
      skip: skipped ? { skipId: skipped.skipId, reason: skipped.reason } : null,
    };
  });
}

/** First unfinished section in book order (skips pass over, never delete). */
function firstUnfinished(book, ledger) {
  const route = buildRoute(book, ledger);
  return route.find((row) => row.status === "unfinished") ?? null;
}

/** Recommendation inputs for a skip, from settled evidence. */
function skipRecommendation(book, ledger) {
  const route = buildRoute(book, ledger);
  const current = route.find((row) => row.status === "unfinished");
  if (!current) return null;
  const settledBefore = route.filter((row) => row.index < current.index && row.status === "settled").length;
  return {
    sectionId: current.sectionId,
    recommendation: settledBefore > 0 && ledger.attempts.length === 0
      ? "prior evidence settles earlier sections; this section can likely be skimmed first"
      : "no strong skip evidence yet",
  };
}

module.exports = { conceptSlugFor, isSettled, buildRoute, firstUnfinished, skipRecommendation };

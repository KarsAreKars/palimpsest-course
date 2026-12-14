/** Versioned additive event log: data/events.jsonl (append-only).
 *  Event IDs are stable and idempotent: `<bookHash>:<content sha256>`, so a
 *  re-delivered append of the same event is a deduped no-op. foldEvents is a
 *  pure rebuild — ledger.json is disposable. */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const EVENT_VERSION = 1;

function contentHash(payload) {
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

/** Read all events (tolerating a torn last line from a crash). */
function readEvents(file) {
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  const events = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      events.push({ id: `torn:${events.length}`, v: EVENT_VERSION, type: "log.torn_line", at: null, payload: { line: line.slice(0, 80) } });
    }
  }
  return events;
}

/** Append one event. Returns { id, deduped } — re-appending identical content
 *  (same type + payload + bookHash) never duplicates the record. Atomic
 *  single-line append. */
function appendEvent(file, bookHash, type, payload = {}, at = null) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const canonical = JSON.stringify({ v: EVENT_VERSION, bookHash, type, payload });
  const id = `${bookHash}:${contentHash(canonical)}`;
  const existing = readEvents(file);
  if (existing.some((event) => event.id === id)) return { id, deduped: true };
  const event = { id, v: EVENT_VERSION, bookHash, type, at: at ?? new Date().toISOString(), payload };
  fs.appendFileSync(file, JSON.stringify(event) + "\n");
  return { id, deduped: false };
}

/** Pure fold of the event stream into derived state. Deterministic: same
 *  events in, same ledger out, so a restart reproduces ledger.json exactly. */
function foldEvents(events) {
  const ledger = {
    version: 1,
    books: {},
    attempts: [],
    hypotheses: {},      // conceptSlug -> [{hypothesisId, statement, confidence, events:[...]}]
    capabilities: [],    // [{id, conceptSlug, statement, at, eventId}]
    skips: [],           // [{bookHash, sectionId, reason, skipId, undone, eventId}]
    sessionsEnded: [],   // [{bookHash, at, eventId, capabilities:[...]}]
  };
  // Replay in log (append) order — the stream is the source of truth; a skip
  // must fold before its undo regardless of lexical id order.
  for (const event of events) {
    if (!event || typeof event !== "object" || typeof event.type !== "string") continue;
    const p = event.payload ?? {};
    switch (event.type) {
      case "book.imported":
        ledger.books[event.bookHash] = { title: p.title, sectionCount: p.sectionCount, importedAt: event.at };
        if (Array.isArray(p.hypotheses)) {
          for (const hypothesis of p.hypotheses) {
            if (!hypothesis || typeof hypothesis.conceptSlug !== "string") continue;
            (ledger.hypotheses[hypothesis.conceptSlug] ??= []).push({
              hypothesisId: hypothesis.hypothesisId,
              statement: hypothesis.statement,
              pattern: typeof hypothesis.pattern === "string" ? hypothesis.pattern : "",
              confidence: "candidate",
              provenance: "derived",
              events: [event.id],
            });
          }
        }
        break;
      case "lesson.attempt": {
        const attempt = {
          conceptSlug: p.conceptSlug, sectionId: p.sectionId,
          checkKind: p.checkKind === "transfer" ? "transfer" : "recognition",
          support: "unaided",
          correct: p.correct === true ? true : p.correct === false ? false : null,
          confidence: p.confidence,
          matchedHypothesisId: p.matchedHypothesisId ?? null,
          highConfidenceError: Boolean(p.highConfidenceError),
          answer: typeof p.answer === "string" ? p.answer : "",
          at: event.at, eventId: event.id, bookHash: event.bookHash,
        };
        ledger.attempts.push(attempt);
        if (attempt.matchedHypothesisId) {
          for (const list of Object.values(ledger.hypotheses)) {
            const hit = list.find((h) => h.hypothesisId === attempt.matchedHypothesisId);
            if (hit) { hit.confidence = "supported"; hit.events.push(event.id); }
          }
        }
        break;
      }
      case "lesson.diagnosis":
        break; // carried inside lesson.attempt payloads; kept as its own event type for audit
      case "route.skip":
        ledger.skips.push({ bookHash: event.bookHash, sectionId: p.sectionId, reason: p.reason, skipId: p.skipId, undone: false, eventId: event.id });
        break;
      case "route.skip_undone": {
        const skip = ledger.skips.find((s) => s.skipId === p.skipId && !s.undone);
        if (skip) skip.undone = true;
        break;
      }
      case "capability.gained":
        ledger.capabilities.push({ id: p.capabilityId, conceptSlug: p.conceptSlug, statement: p.statement, at: event.at, eventId: event.id, bookHash: event.bookHash });
        break;
      case "lesson.session_ended":
        ledger.sessionsEnded.push({ bookHash: event.bookHash, at: event.at, eventId: event.id, capabilities: Array.isArray(p.capabilities) ? p.capabilities : [] });
        break;
    }
  }
  return ledger;
}

/** Rebuild and atomically write ledger.json. */
function rebuildLedger(eventsFile, ledgerFile) {
  const ledger = foldEvents(readEvents(eventsFile));
  fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
  const staging = ledgerFile + ".partial";
  fs.writeFileSync(staging, JSON.stringify(ledger, null, 2));
  fs.renameSync(staging, ledgerFile);
  return ledger;
}

module.exports = { EVENT_VERSION, readEvents, appendEvent, foldEvents, rebuildLedger };

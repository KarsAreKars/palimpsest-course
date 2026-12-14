/** Backend activation state + the frontend call-bridge handlers.
 *  Handles: importHpub, discoverPalimpsest, startCourse/courseAgentState,
 *  sendCourseMessage/abortCourse, courseState, route/settings, and the
 *  read-only native-answer diagnostic retained for existing question cards. */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { unpackHpub, HpubError } = require("./hpub.cjs");
const { loadBook } = require("./book.cjs");
const { buildRoute, firstUnfinished } = require("./route.cjs");
const { appendEvent, readEvents, rebuildLedger } = require("./events.cjs");
const { paths, loadSettings, saveSettings, readJson, writeJsonAtomic } = require("./store.cjs");

function createState(ctx) {
  const p = paths(ctx.dataDirectory);
  let bookCache = { bookHash: null, book: null, mtime: 0 };
  let ledgerCache = { mtime: 0, value: null };

  function courseRecord() {
    const saved = readJson(p.course, {});
    return {
      activeBookHash: typeof saved.activeBookHash === "string" ? saved.activeBookHash : null,
      conversations: saved.conversations && typeof saved.conversations === "object" && !Array.isArray(saved.conversations)
        ? saved.conversations
        : {},
      nativeSessions: saved.nativeSessions && typeof saved.nativeSessions === "object" && !Array.isArray(saved.nativeSessions)
        ? saved.nativeSessions
        : {},
    };
  }

  function currentBookHash() {
    return courseRecord().activeBookHash ?? bookCache.bookHash;
  }

  function currentBook() {
    const activeBookHash = courseRecord().activeBookHash;
    if (bookCache.bookHash && bookCache.book && (!activeBookHash || activeBookHash === bookCache.bookHash)) {
      const stat = fs.statSync(path.join(p.books, bookCache.bookHash, "manifest.json"), { throwIfNoEntry: false });
      if (stat && stat.mtimeMs === bookCache.mtime) return bookCache.book;
    }
    if (!fs.existsSync(p.books)) return null;
    let bookHash = activeBookHash;
    if (!bookHash || !fs.existsSync(path.join(p.books, bookHash, "manifest.json"))) {
      // Backward compatibility for pre-course.json data only. New imports always
      // persist a deliberate active-book selection.
      const dirs = fs.readdirSync(p.books, { withFileTypes: true }).filter((d) => d.isDirectory());
      if (dirs.length === 0) return null;
      bookHash = dirs[0].name;
    }
    const dir = path.join(p.books, bookHash);
    const book = loadBook(dir);
    const stat = fs.statSync(path.join(dir, "manifest.json"));
    bookCache = { bookHash, book, mtime: stat.mtimeMs };
    return book;
  }

  function selectBook(bookHash) {
    if (typeof bookHash !== "string" || !/^[a-f0-9]{64}$/.test(bookHash)) throw new Error("A valid bookHash is required");
    if (!fs.existsSync(path.join(p.books, bookHash, "manifest.json"))) throw new Error("The selected book is no longer imported");
    const saved = courseRecord();
    writeJsonAtomic(p.course, { ...saved, activeBookHash: bookHash });
    if (bookCache.bookHash !== bookHash) bookCache = { bookHash: null, book: null, mtime: 0 };
    return bookHash;
  }

  function conversation(bookHash = currentBookHash()) {
    if (!bookHash) return null;
    const value = courseRecord().conversations[bookHash];
    return value && typeof value === "object" && typeof value.agentId === "string" ? { ...value } : null;
  }

  function saveConversation(bookHash, value) {
    const saved = courseRecord();
    const conversations = { ...saved.conversations, [bookHash]: { ...value } };
    writeJsonAtomic(p.course, { ...saved, activeBookHash: bookHash, conversations });
    return conversations[bookHash];
  }

  function nativeSession(bookHash = currentBookHash()) {
    if (!bookHash) return null;
    const value = courseRecord().nativeSessions[bookHash];
    return value && typeof value.sessionId === "string" && value.sessionId ? { ...value } : null;
  }

  function saveNativeSession(bookHash, value) {
    const saved = courseRecord();
    const nativeSessions = { ...saved.nativeSessions, [bookHash]: { ...value } };
    writeJsonAtomic(p.course, { ...saved, activeBookHash: bookHash, nativeSessions });
    return nativeSessions[bookHash];
  }

  function clearNativeSession(bookHash) {
    const saved = courseRecord();
    const nativeSessions = { ...saved.nativeSessions };
    delete nativeSessions[bookHash];
    writeJsonAtomic(p.course, { ...saved, nativeSessions });
    return { cleared: true };
  }

  function ledger() {
    const stat = fs.statSync(p.events, { throwIfNoEntry: false });
    const mtime = stat ? stat.mtimeMs : 0;
    if (ledgerCache.value && ledgerCache.mtime === mtime) return ledgerCache.value;
    const value = rebuildLedger(p.events, p.ledger);
    ledgerCache = { mtime, value };
    return value;
  }

  function recordAttempt(payload) {
    const result = appendEvent(p.events, payload.bookHash ?? currentBookHash() ?? "unknown", "lesson.attempt", payload);
    ledger(); // refresh derived ledger
    return result;
  }

  function recordCapability(payload) {
    const capabilityId = payload.capabilityId ?? crypto.randomUUID();
    const result = appendEvent(p.events, payload.bookHash ?? currentBookHash() ?? "unknown", "capability.gained", { ...payload, capabilityId });
    ledger();
    return result;
  }

  function recordSessionEnd(payload) {
    const result = appendEvent(p.events, payload.bookHash ?? currentBookHash() ?? "unknown", "lesson.session_ended", { capabilities: payload.capabilities ?? [] });
    ledger();
    return result;
  }

  function recordDiagnosis(payload) {
    const result = appendEvent(p.events, payload.bookHash ?? currentBookHash() ?? "unknown", "lesson.diagnosis", {
      conceptSlug: payload.conceptSlug,
      checkKind: payload.checkKind ?? "recognition",
      support: payload.support ?? "unaided",
      matchedHypothesisId: payload.matchedHypothesisId,
      anchor: payload.anchor ?? null,
    });
    ledger();
    return result;
  }

  function hypothesesForCurrentSection() {
    const book = currentBook();
    if (!book) return [];
    const current = firstUnfinished(book, ledger());
    if (!current) return [];
    return (ledger().hypotheses[current.sectionId] ?? []).map((h) => ({
      hypothesisId: h.hypothesisId,
      statement: h.statement,
      confidence: h.confidence,
      provenance: h.provenance,
    }));
  }

  return {
    p, paths: p, currentBook, currentBookHash, selectBook, conversation, saveConversation,
    nativeSession, saveNativeSession, clearNativeSession,
    ledger, recordAttempt, recordCapability, recordSessionEnd, recordDiagnosis, hypothesesForCurrentSection,
  };
}

/** Import one hpub (buffer + optional display name) into data/books/<hash>. */
function importBuffer(state, buffer, sourceName) {
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) throw new HpubError("importHpub expects {name, dataBase64}");
  const probeDir = path.join(state.p.books, ".probe");
  let result;
  try {
    result = unpackHpub(Buffer.from(buffer), probeDir);
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
  const { bookHash } = result;
  const dest = path.join(state.p.books, bookHash);
  unpackHpub(Buffer.from(buffer), dest);
  const book = loadBook(dest);
  let misconceptions = [];
  try {
    const extra = JSON.parse(fs.readFileSync(path.join(dest, "misconceptions.json"), "utf8"));
    if (Array.isArray(extra)) misconceptions = extra.filter((m) => m && typeof m.conceptSlug === "string" && typeof m.statement === "string");
  } catch { /* optional entry — absence means no seeded hypotheses */ }
  appendEvent(state.p.events, bookHash, "book.imported", {
    title: book.title,
    sectionCount: book.sections.length,
    source: sourceName ?? "unknown",
    hypotheses: misconceptions.map((m) => ({
      conceptSlug: m.conceptSlug,
      hypothesisId: m.hypothesisId ?? `${bookHash}:${m.conceptSlug}`,
      statement: m.statement,
      pattern: typeof m.pattern === "string" ? m.pattern : "",
    })),
  });
  state.selectBook(bookHash);
  state.ledger();
  state.currentBook(); // warm the cache for the deliberately selected book
  return { bookHash, title: book.title, sectionCount: book.sections.length };
}

/** Scan a folder for *.hpub and import the first unread one. */
function discoverPalimpsest(state, folder) {
  const settings = loadSettings(state.p);
  const scanFolder = (typeof folder === "string" && folder.trim()) ? folder.trim() : settings.palimpsestFolder;
  if (!scanFolder) return { found: false, reason: "no Palimpsest books folder configured (set it in the plugin's Settings)" };
  if (!fs.existsSync(scanFolder) || !fs.statSync(scanFolder).isDirectory()) return { found: false, reason: `folder not found: ${scanFolder}` };
  const candidates = fs.readdirSync(scanFolder).filter((name) => name.toLowerCase().endsWith(".hpub")).sort();
  const known = new Set(fs.existsSync(state.p.books) ? fs.readdirSync(state.p.books) : []);
  for (const name of candidates) {
    const full = path.join(scanFolder, name);
    const buffer = fs.readFileSync(full);
    let hash;
    try {
      const { bookHashOf } = require("./hpub.cjs");
      const { readZip } = require("./zip.cjs");
      hash = bookHashOf(readZip(buffer)["book.pdf"]);
    } catch { continue; } // not a readable hpub; keep scanning
    if (known.has(hash)) continue;
    return { found: true, imported: importBuffer(state, buffer, name) };
  }
  return { found: false, reason: candidates.length ? "all discovered hpub books are already imported" : "no .hpub files in that folder" };
}

function registerHandlers(ctx, state, courseAgent) {
  const handles = [];
  const handle = (name, fn) => handles.push(ctx.handle(name, fn));

  handle("importHpub", (input) => {
    const data = input && typeof input.dataBase64 === "string" ? input.dataBase64 : null;
    const name = input && typeof input.name === "string" ? input.name : "book.hpub";
    if (!data) throw new HpubError("importHpub expects {name, dataBase64}");
    return importBuffer(state, Buffer.from(data, "base64"), name);
  });

  handle("discoverPalimpsest", (input) => discoverPalimpsest(state, input?.folder));

  handle("startCourse", (input) => courseAgent.start(input));
  handle("courseAgentState", (input) => courseAgent.state(input));
  handle("sendCourseMessage", (input) => courseAgent.send(input));
  handle("abortCourse", (input) => courseAgent.abort(input));

  handle("nativeSessionState", (input) => {
    const bookHash = typeof input?.bookHash === "string" ? input.bookHash : state.currentBookHash();
    const mapped = state.nativeSession(bookHash);
    if (mapped && !ctx.learning.getSession(mapped.sessionId)) {
      state.clearNativeSession(bookHash);
      return { bookHash, sessionId: null, missing: true };
    }
    return { bookHash, ...(mapped ?? { sessionId: null }) };
  });
  handle("registerNativeSession", (input) => {
    const bookHash = typeof input?.bookHash === "string" ? input.bookHash : state.currentBookHash();
    if (!bookHash || typeof input?.sessionId !== "string" || !input.sessionId) {
      throw new Error("registerNativeSession expects {bookHash, sessionId, title}");
    }
    return state.saveNativeSession(bookHash, {
      sessionId: input.sessionId,
      title: typeof input.title === "string" ? input.title : "Palimpsest Course",
      createdAt: new Date().toISOString(),
    });
  });

  handle("courseState", () => {
    const book = state.currentBook();
    if (!book) return { imported: false };
    const ledger = state.ledger();
    return {
      imported: true,
      bookHash: state.currentBookHash(),
      title: book.title,
      route: buildRoute(book, ledger),
      current: firstUnfinished(book, ledger),
    };
  });

  handle("listBooks", () => {
    if (!fs.existsSync(state.p.books)) return { books: [] };
    const ledger = state.ledger();
    const books = [];
    for (const entry of fs.readdirSync(state.p.books, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const manifestPath = path.join(state.p.books, entry.name, "manifest.json");
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const book = loadBook(path.join(state.p.books, entry.name));
        const mapped = state.nativeSession(entry.name);
        const nativeSessionId = mapped && ctx.learning.getSession(mapped.sessionId) ? mapped.sessionId : null;
        if (mapped && !nativeSessionId) state.clearNativeSession(entry.name);
        books.push({
          bookHash: entry.name,
          title: book.title,
          current: firstUnfinished(book, ledger),
          sectionCount: book.sections.length,
          nativeSessionId,
        });
      } catch { /* malformed imports stay out of the actionable library */ }
    }
    books.sort((a, b) => a.title.localeCompare(b.title));
    return { books, activeBookHash: state.currentBookHash() };
  });

  handle("selectBook", (input) => {
    const bookHash = state.selectBook(input?.bookHash);
    const book = state.currentBook();
    const ledger = state.ledger();
    return {
      imported: true,
      bookHash,
      title: book.title,
      route: buildRoute(book, ledger),
      current: firstUnfinished(book, ledger),
    };
  });

  handle("recordSkip", (input) => {
    if (!input || typeof input.sectionId !== "string") throw new Error("recordSkip expects {sectionId, reason?}");
    const skipId = crypto.randomUUID();
    appendEvent(state.p.events, state.currentBookHash() ?? "unknown", "route.skip", { sectionId: input.sectionId, reason: typeof input.reason === "string" ? input.reason : "smart skip", skipId });
    state.ledger();
    return { skipId };
  });

  handle("undoSkip", (input) => {
    if (!input || typeof input.skipId !== "string") throw new Error("undoSkip expects {skipId}");
    const events = readEvents(state.p.events);
    const skip = events.find((e) => e.type === "route.skip" && e.payload?.skipId === input.skipId);
    if (!skip) throw new Error(`no such skip: ${input.skipId}`);
    const result = appendEvent(state.p.events, skip.bookHash, "route.skip_undone", { skipId: input.skipId });
    state.ledger();
    return { undone: !result.deduped };
  });

  handle("getSettings", () => loadSettings(state.p));
  handle("setSettings", (input) => {
    const current = loadSettings(state.p);
    const next = { ...current };
    if (typeof input?.palimpsestFolder === "string") next.palimpsestFolder = input.palimpsestFolder;
    if (typeof input?.telemetry === "boolean") next.telemetry = input.telemetry;
    if (typeof input?.experiments === "boolean") next.experiments = input.experiments;
    saveSettings(state.p, next);
    return next;
  });

  // Read-only diagnostic over host learning records (used by the smoke test).
  handle("readSessionAnswers", (input) => {
    const chatId = input && typeof input.chatId === "string" ? input.chatId : "";
    if (!chatId) throw new Error("readSessionAnswers expects {chatId}");
    const session = ctx.learning.getSession(chatId);
    if (!session) return { found: false };
    const envelopes = [];
    for (const message of session.messages ?? []) {
      if (!message || typeof message !== "object") continue;
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part && typeof part === "object" && part.kind === "plugin-question" && part.pluginId === "palimpsest-course") envelopes.push(part);
      }
      const details = message.details;
      if (details && typeof details === "object" && details.kind === "plugin-question" && details.pluginId === "palimpsest-course") envelopes.push(details);
    }
    return { found: true, envelopes, messageCount: session.messages?.length ?? 0 };
  });

  return () => handles.forEach((unregister) => unregister());
}

module.exports = { createState, importBuffer, discoverPalimpsest, registerHandlers };

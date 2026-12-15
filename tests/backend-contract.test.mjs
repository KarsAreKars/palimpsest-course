import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const FIXTURE = path.resolve(import.meta.dirname, "../fixtures/tiny-book.hpub");
const { readZip } = require("../dist/lib/zip.cjs");
const FIXTURE_MANIFEST = JSON.parse(readZip(require("node:fs").readFileSync(FIXTURE))["manifest.json"].toString("utf8"));
const PAGE1_ANCHOR = (({ page, md_char_start, md_char_end }) => ({ page, md_char_start, md_char_end }))(FIXTURE_MANIFEST.alignment[0]);

/** Activate the real backend against public-API host mocks over a temp data dir. */
function activateBackend(t, options = {}) {
  const dataDirectory = options.dataDirectory ?? fs.mkdtempSync(path.join(os.tmpdir(), "pc-backend-"));
  t.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
  const registrations = { questionTypes: [], tools: [], instructions: [], handles: new Map(), agentDefinitions: new Map() };
  const runtime = options.runtime ?? { records: new Map(), nextId: 1, createCalls: [], sendCalls: [], runCalls: [] };
  const catalog = options.catalog ?? {
    models: [{ provider: "fixture", id: "course-model" }],
    defaults: { model: { provider: "fixture", id: "course-model" }, thinkingLevel: "low" },
  };
  const clone = (value) => structuredClone(value);
  const snapshot = (id) => {
    const record = runtime.records.get(id);
    if (!record) throw new Error(`Unknown managed agent: ${id}`);
    return clone(record);
  };
  const agents = {
    register(definition) {
      registrations.agentDefinitions.set(definition.id, definition);
      return () => registrations.agentDefinitions.delete(definition.id);
    },
    create(definitionId) {
      if (!registrations.agentDefinitions.has(definitionId)) throw new Error("Definition is not registered");
      const id = `agent-${runtime.nextId++}`;
      const record = { version: 1, id, definitionId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [], pending: [], status: "idle", acceptedInputs: [] };
      runtime.records.set(id, record);
      runtime.createCalls.push({ id, definitionId });
      return snapshot(id);
    },
    get: snapshot,
    list: () => [...runtime.records.values()].map((record) => clone(record)),
    async send(id, text, sendOptions) {
      const record = runtime.records.get(id);
      runtime.sendCalls.push({ id, text, options: clone(sendOptions) });
      if (record.acceptedInputs.includes(sendOptions.requestId)) return snapshot(id);
      if (options.failFirstSend && runtime.sendCalls.length === 1) throw new Error("loopback provider unavailable");
      record.acceptedInputs.push(sendOptions.requestId);
      record.messages.push({ role: "user", content: text });
      if (options.autoGround) {
        const definition = registrations.agentDefinitions.get(record.definitionId);
        const tool = definition.tools.find((candidate) => candidate.name === "course_state");
        const grounded = await tool.execute("grounding-1", {}, new AbortController().signal);
        record.messages.push({ role: "toolResult", toolCallId: "grounding-1", toolName: "course_state", content: grounded.content, details: grounded.details });
        record.messages.push({ role: "assistant", content: `⟦book p.${grounded.details.section.pages[0]}⟧ Opening plan for ${grounded.details.section.heading}: ${grounded.details.section.passage}` });
      }
      record.status = "idle";
      return snapshot(id);
    },
    async run(id, runOptions) {
      runtime.runCalls.push({ id, options: clone(runOptions) });
      const record = runtime.records.get(id);
      if (!record.acceptedInputs.includes(runOptions.requestId)) record.acceptedInputs.push(runOptions.requestId);
      record.status = "idle";
      return snapshot(id);
    },
    abort(id) { runtime.records.get(id).status = "interrupted"; },
  };
  const hostCleanups = [];
  const ctx = {
    dataDirectory,
    signal: new AbortController().signal,
    cleanup(fn) { hostCleanups.push(fn); },
    handle: (name, fn) => { registrations.handles.set(name, fn); return () => registrations.handles.delete(name); },
    registerQuestionType: (def) => { registrations.questionTypes.push(def); return () => {}; },
    registerTools: (contribution) => { registrations.tools.push(contribution); return () => {}; },
    registerInstructions: (contribution) => { registrations.instructions.push(contribution); return () => {}; },
    learning: { getSession: () => null, listSessions: () => [], readGraphFile: () => [], directory: dataDirectory },
    inference: { catalog: async () => clone(catalog) },
    agents,
  };
  const backend = require("../dist/backend.cjs");
  const cleanup = backend.activate(ctx);
  let active = true;
  const deactivate = () => {
    if (!active) return;
    active = false;
    cleanup?.();
    for (const fn of hostCleanups.splice(0).reverse()) fn();
  };
  t.after(deactivate);
  const call = (name, input) => {
    const fn = registrations.handles.get(name);
    if (!fn) throw new Error(`handle not registered: ${name}`);
    return fn(input);
  };
  return { ctx, registrations, call, dataDirectory, runtime, catalog, deactivate };
}

function importFixture(call) {
  const dataBase64 = fs.readFileSync(FIXTURE).toString("base64");
  return call("importHpub", { name: "tiny-book.hpub", dataBase64 });
}

test("managed course import → create → send produces a grounded opening through shared course_state", async (t) => {
  const { registrations, call, runtime } = activateBackend(t, { autoGround: true });
  const imported = importFixture(call);
  const started = await call("startCourse", { bookHash: imported.bookHash, requestId: "open-tiny-1" });
  assert.equal(started.needsModelSetup, false);
  assert.equal(started.bookHash, imported.bookHash);
  assert.equal(runtime.createCalls.length, 1);
  assert.equal(runtime.sendCalls.length, 1);
  assert.equal(runtime.sendCalls[0].options.purpose, "user");
  assert.equal(runtime.sendCalls[0].options.requestId, "open-tiny-1");
  assert.match(runtime.sendCalls[0].text, /first tool call must be course_state/i);
  const toolResult = started.snapshot.messages.find((message) => message.role === "toolResult");
  assert.equal(toolResult.toolName, "course_state");
  assert.equal(toolResult.details.section.id, "section-1-the-claim");
  assert.ok(toolResult.details.section.passage.length > 0);
  assert.ok(toolResult.details.sectionAnchors.length > 0);
  const opening = started.snapshot.messages.find((message) => message.role === "assistant");
  assert.match(opening.content, /^⟦book p\.1⟧ Opening plan for .*The Claim/);
  const nativeTools = registrations.tools[0].create({ chatId: "native", agent: "teacher" });
  const nativeGrounding = await nativeTools[0].execute("native-grounding", {});
  assert.deepEqual(nativeGrounding.details.section, toolResult.details.section);
  assert.deepEqual(nativeGrounding.details.anchorWhitelist, toolResult.details.anchorWhitelist);
});

test("missing host model defaults returns needsModelSetup without losing import or creating an agent", async (t) => {
  const emptyCatalog = { models: [], defaults: null };
  const { call, runtime, catalog } = activateBackend(t, { catalog: emptyCatalog, autoGround: true });
  const imported = importFixture(call);
  const blocked = await call("startCourse", { bookHash: imported.bookHash, requestId: "open-after-model" });
  assert.equal(blocked.needsModelSetup, true);
  assert.equal(runtime.createCalls.length, 0);
  assert.equal(runtime.sendCalls.length, 0);
  assert.equal(call("courseState").bookHash, imported.bookHash);
  catalog.models.push({ provider: "fixture", id: "course-model" });
  const opened = await call("startCourse", {
    bookHash: imported.bookHash,
    requestId: "open-after-model",
    model: { provider: "fixture", id: "course-model" },
  });
  assert.equal(opened.needsModelSetup, false);
  assert.equal(runtime.createCalls.length, 1);
  assert.equal(runtime.sendCalls.length, 1);
});

test("start retry is idempotent across send failure and repeated resume", async (t) => {
  const { call, runtime } = activateBackend(t, { autoGround: true, failFirstSend: true });
  const imported = importFixture(call);
  await assert.rejects(call("startCourse", { bookHash: imported.bookHash, requestId: "stable-open" }), /provider unavailable/);
  assert.equal(runtime.createCalls.length, 1);
  const retried = await call("startCourse", { bookHash: imported.bookHash, requestId: "stable-open", retry: true });
  assert.equal(runtime.createCalls.length, 1, "retry reuses the created managed conversation");
  assert.equal(runtime.sendCalls.length, 2);
  assert.equal(runtime.sendCalls[1].options.requestId, "stable-open");
  assert.equal(retried.snapshot.messages.filter((message) => message.role === "user").length, 1);
  await call("startCourse", { bookHash: imported.bookHash, requestId: "stable-open" });
  assert.equal(runtime.createCalls.length, 1);
  assert.equal(runtime.sendCalls.length, 2, "accepted opening is never sent twice");
});

test("abort retains the managed conversation and explicit retry resumes without another opening", async (t) => {
  const { call, runtime } = activateBackend(t, { autoGround: true });
  const imported = importFixture(call);
  const opened = await call("startCourse", { bookHash: imported.bookHash, requestId: "abort-open" });
  assert.deepEqual(await call("abortCourse", { bookHash: imported.bookHash }), { aborted: true, agentId: opened.agentId });
  assert.equal(call("courseAgentState", { bookHash: imported.bookHash }).snapshot.status, "interrupted");
  const retried = await call("startCourse", { bookHash: imported.bookHash, requestId: "retry-after-abort", retry: true });
  assert.equal(retried.agentId, opened.agentId);
  assert.equal(runtime.runCalls.length, 1);
  assert.equal(runtime.runCalls[0].options.purpose, "user");
  assert.equal(runtime.createCalls.length, 1);
  assert.equal(runtime.sendCalls.length, 1);
});

test("reload re-registers the persisted definition and resumes the same managed conversation", async (t) => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "pc-reload-"));
  const runtime = { records: new Map(), nextId: 1, createCalls: [], sendCalls: [], runCalls: [] };
  const first = activateBackend(t, { dataDirectory, runtime, autoGround: true });
  const imported = importFixture(first.call);
  const opened = await first.call("startCourse", { bookHash: imported.bookHash, requestId: "reload-open" });
  first.deactivate();

  const second = activateBackend(t, { dataDirectory, runtime, autoGround: true });
  assert.equal(second.registrations.agentDefinitions.size, 1, "persisted model definition re-registered on activation");
  const resumed = await second.call("startCourse", { bookHash: imported.bookHash, requestId: "reload-open" });
  assert.equal(resumed.agentId, opened.agentId);
  assert.equal(resumed.resumed, true);
  assert.equal(second.call("courseState").bookHash, imported.bookHash);
  assert.equal(runtime.createCalls.length, 1);
  assert.equal(runtime.sendCalls.length, 1);
  assert.ok(resumed.snapshot.messages.some((message) => message.role === "assistant" && /Opening plan/.test(message.content)));
});

test("backend contributes one check, tools, and instructions to prober, teacher, and practice", (t) => {
  const { registrations } = activateBackend(t);
  assert.equal(registrations.questionTypes.length, 1);
  assert.equal(registrations.questionTypes[0].id, "palimpsest-check");
  assert.equal(registrations.questionTypes[0].contractVersion, 1);
  assert.equal(registrations.questionTypes[0].showThinking, false);
  assert.ok(registrations.questionTypes[0].teach?.toolName, "teach posing tool required");
  assert.equal(registrations.questionTypes[0].probe?.toolName, registrations.questionTypes[0].teach?.toolName, "new sessions begin in the prober role and need the same check");
  assert.equal(registrations.tools.length, 1);
  assert.deepEqual(registrations.tools[0].agents, ["prober", "teacher", "practice"]);
  assert.equal(registrations.instructions.length, 1);
  assert.deepEqual(registrations.instructions[0].agents, ["prober", "teacher", "practice"]);
  assert.match(registrations.instructions[0].text, /no quiz wall/i);
  assert.match(registrations.instructions[0].text, /Meno Recognition Loop/);
  assert.match(registrations.instructions[0].text, /at most one fresh unaided transfer application/i);
  assert.match(registrations.instructions[0].text, /recitation, assisted repair, retries, and agent-completed work are diagnostic evidence, never capability/i);
});

test("check payload schema is legacy-compatible and has no generic thinking field", (t) => {
  const { registrations, call } = activateBackend(t);
  importFixture(call);
  const def = registrations.questionTypes[0];
  const { QUESTION_SCHEMA, ANSWER_SCHEMA } = require("../dist/lib/teach.cjs");
  assert.deepEqual(QUESTION_SCHEMA.required, ["conceptSlug", "anchor"]);
  assert.deepEqual(QUESTION_SCHEMA.properties.checkKind.enum, ["recognition", "transfer"]);
  assert.equal(QUESTION_SCHEMA.properties.checkKind.default, "recognition");
  assert.deepEqual(QUESTION_SCHEMA.properties.support.enum, ["unaided"]);
  assert.equal(QUESTION_SCHEMA.properties.support.default, "unaided");
  assert.equal(QUESTION_SCHEMA.properties.thinking, undefined);
  assert.deepEqual(Object.keys(ANSWER_SCHEMA.properties).sort(), ["answer", "confidence"]);
  assert.equal(ANSWER_SCHEMA.properties.thinking, undefined);
  assert.equal(def.showThinking, false);

  const legacy = { question: "Which letter opens the book?", payload: { conceptSlug: "section-1-the-claim", sectionId: "section-1-the-claim", anchor: PAGE1_ANCHOR } };
  assert.equal(def.validateQuestion({ input: legacy }), undefined);
  const transfer = structuredClone(legacy);
  transfer.payload.checkKind = "transfer";
  transfer.payload.support = "unaided";
  assert.equal(def.validateQuestion({ input: transfer }), undefined);
  const assisted = structuredClone(transfer);
  assisted.payload.support = "agent-assisted";
  assert.match(def.validateQuestion({ input: assisted })[0], /support must be unaided/);
  const invalidKind = structuredClone(legacy);
  invalidKind.payload.checkKind = "recitation";
  assert.match(def.validateQuestion({ input: invalidKind })[0], /checkKind must be recognition \| transfer/);
});

test("validateQuestion gates the anchor whitelist; validateAnswer gates confidence", (t) => {
  const { registrations, call } = activateBackend(t);
  importFixture(call);
  const def = registrations.questionTypes[0];
  const goodAnchor = PAGE1_ANCHOR;
  const makeInput = (anchor) => ({ question: "Which letter opens the book?", payload: { conceptSlug: "section-1-the-claim", sectionId: "section-1-the-claim", anchor, prompt: "Which letter opens the book?" } });
  assert.equal(def.validateQuestion({ input: makeInput(goodAnchor) }), undefined);
  const bad = def.validateQuestion({ input: makeInput({ page: 9, md_char_start: 0, md_char_end: 5 }) });
  assert.ok(Array.isArray(bad) && /whitelist/.test(bad[0]));
  const badSection = makeInput(goodAnchor);
  badSection.payload.sectionId = "T";
  assert.equal(def.validateQuestion({ input: badSection }), undefined, "route labels are advisory; exact anchors, not section IDs, gate citation validity");
  assert.equal(def.validateAnswer({ answer: { answer: "  ", confidence: "sure" } })[0], "answer is empty");
  assert.equal(def.validateAnswer({ answer: { answer: "alpha", confidence: "maybe" } })[0], "confidence must be sure | think-so | guessing");
  assert.equal(def.validateAnswer({ answer: { answer: "alpha", confidence: "sure" } }), undefined);
});

test("gradeAnswer diagnoses the seeded hypothesis, returns finite JSON, and appends lesson.attempt", async (t) => {
  const { registrations, call, dataDirectory } = activateBackend(t);
  importFixture(call);
  const def = registrations.questionTypes[0];
  const grading = await def.gradeAnswer({
    input: { question: "q", payload: { conceptSlug: "section-1-the-claim", sectionId: "section-1-the-claim", anchor: PAGE1_ANCHOR, prompt: "q" } },
    answer: { answer: "beta", confidence: "sure" },
    signal: new AbortController().signal,
  });
  assert.equal(grading.matchedHypothesisId, "tiny:opens-with-beta");
  assert.equal(grading.highConfidenceError, true);
  assert.equal(grading.checkKind, "recognition");
  assert.equal(grading.support, "unaided");
  assert.equal(typeof grading.passage, "string", "page-cited counterexample passage is supplied for the teacher");
  const events = fs.readFileSync(path.join(dataDirectory, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const attempt = events.find((event) => event.type === "lesson.attempt");
  assert.ok(attempt, "lesson.attempt event must be appended");
  assert.equal(attempt.payload.answer, "beta");
  assert.equal(attempt.payload.confidence, "sure");
  assert.equal(attempt.payload.checkKind, "recognition");
  assert.equal(attempt.payload.support, "unaided");
  assert.equal(attempt.payload.matchedHypothesisId, "tiny:opens-with-beta");
  const diagnosis = events.find((event) => event.type === "lesson.diagnosis");
  assert.equal(diagnosis.payload.checkKind, "recognition");
  assert.equal(diagnosis.payload.support, "unaided");
  assert.equal(diagnosis.payload.matchedHypothesisId, "tiny:opens-with-beta");
  const tools = registrations.tools[0].create({ chatId: "chat-recognition", agent: "teacher" });
  const grounded = await tools[0].execute("recognition-evidence", {});
  assert.equal(grounded.details.evidence.recentChecks.length, 1);
  assert.equal(grounded.details.evidence.recentChecks[0].checkKind, "recognition");
  assert.equal(grounded.details.evidence.recentChecks[0].support, "unaided");
  assert.equal(grounded.details.evidence.recentChecks[0].matchedHypothesisId, "tiny:opens-with-beta");
});

test("fresh transfer stays unaided diagnostic evidence, not automatic capability or progression", async (t) => {
  const { registrations, call, dataDirectory } = activateBackend(t);
  importFixture(call);
  const def = registrations.questionTypes[0];
  const grading = await def.gradeAnswer({
    input: {
      question: "Apply the claim to a new example.",
      payload: {
        conceptSlug: "section-1-the-claim",
        sectionId: "section-1-the-claim",
        anchor: PAGE1_ANCHOR,
        checkKind: "transfer",
      },
    },
    answer: { answer: "alpha", confidence: "think-so" },
    signal: new AbortController().signal,
  });
  assert.equal(grading.checkKind, "transfer");
  assert.equal(grading.support, "unaided", "omitted support defaults to unaided");
  assert.equal(grading.matchedHypothesisId, null);

  const events = fs.readFileSync(path.join(dataDirectory, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const attempt = events.find((event) => event.type === "lesson.attempt");
  assert.equal(attempt.payload.checkKind, "transfer");
  assert.equal(attempt.payload.support, "unaided");
  assert.equal(attempt.payload.correct, null, "absence of a misconception match is not a correctness verdict");
  assert.equal(events.some((event) => event.type === "capability.gained"), false);

  const tools = registrations.tools[0].create({ chatId: "chat-transfer", agent: "teacher" });
  const grounded = await tools[0].execute("transfer-evidence", {});
  assert.equal(grounded.details.evidence.recentChecks.length, 1);
  assert.deepEqual(grounded.details.evidence.recentChecks[0], {
    conceptSlug: "section-1-the-claim",
    sectionId: "section-1-the-claim",
    checkKind: "transfer",
    support: "unaided",
    answer: "alpha",
    confidence: "think-so",
    matchedHypothesisId: null,
    highConfidenceError: false,
    correct: null,
    at: attempt.at,
  });
  assert.deepEqual(grounded.details.evidence.capabilities, []);
  assert.ok(grounded.details.route.every((row) => row.status === "unfinished"));
});

test("course_state tool returns current section + whitelist; capability input records capability.gained", async (t) => {
  const { registrations, call, dataDirectory } = activateBackend(t);
  importFixture(call);
  const tools = registrations.tools[0].create({ chatId: "chat-1", agent: "teacher" });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "course_state");
  const result = await tools[0].execute("id-1", {});
  assert.equal(result.details.imported, true);
  assert.equal(result.details.title, "Tiny Book");
  assert.equal(result.details.section.id, "section-1-the-claim");
  assert.equal(result.details.anchorWhitelist.length, 3);
  assert.ok(Array.isArray(result.details.evidence.hypotheses));
  assert.ok(result.details.sectionAnchors.length > 0);
  assert.match(result.content[0].text, /Opening passage:/);
  assert.ok(result.content[0].text.includes(JSON.stringify(result.details.sectionAnchors[0])), "the model-visible text must contain an exact valid anchor, not only a count");
  const recorded = await tools[0].execute("id-2", { capability: "can name the opening letter of the book" });
  assert.match(recorded.details.evidence.capabilities.at(-1).statement, /opening letter/);
  const closed = await tools[0].execute("id-3", { sessionEnded: true, capabilities: ["can name the opening letter of the book"] });
  assert.equal(closed.details.imported, true);
  const events = fs.readFileSync(path.join(dataDirectory, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.ok(events.some((event) => event.type === "capability.gained"));
  assert.ok(events.some((event) => event.type === "lesson.session_ended"));
});

test("stale native chat mappings are cleared instead of opening a 404", (t) => {
  const { call } = activateBackend(t);
  const imported = importFixture(call);
  call("registerNativeSession", { bookHash: imported.bookHash, sessionId: "deleted-chat", title: "Tiny Book" });
  const state = call("nativeSessionState", { bookHash: imported.bookHash });
  assert.equal(state.sessionId, null);
  assert.equal(state.missing, true);
  const library = call("listBooks");
  assert.equal(library.books[0].nativeSessionId, null);
});

test("readSessionAnswers surfaces the host-saved plugin-question envelope", (t) => {
  const saved = {
    messages: [
      { role: "user", content: [{ type: "text", text: "begin" }] },
      { role: "toolResult", content: [{
        kind: "plugin-question", questionId: "q1", pluginId: "palimpsest-course", typeId: "palimpsest-check",
        contractVersion: 1, answer: { answer: "beta", confidence: "guessing" }, answeredAt: "2026-12-09T00:00:00Z",
      }] },
    ],
  };
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "pc-backend-"));
  t.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
  const registrations = { handles: new Map() };
  const ctx = {
    dataDirectory,
    cleanup() {},
    handle: (name, fn) => { registrations.handles.set(name, fn); return () => {}; },
    registerQuestionType: () => () => {}, registerTools: () => () => {}, registerInstructions: () => () => {},
    learning: { getSession: (id) => (id === "chat-x" ? saved : null) },
  };
  require("../dist/backend.cjs").activate(ctx);
  const proof = registrations.handles.get("readSessionAnswers")({ chatId: "chat-x" });
  assert.equal(proof.found, true);
  assert.equal(proof.envelopes.length, 1);
  assert.equal(proof.envelopes[0].pluginId, "palimpsest-course");
  assert.equal(proof.envelopes[0].typeId, "palimpsest-check");
  assert.deepEqual(proof.envelopes[0].answer, { answer: "beta", confidence: "guessing" });
});

test("settings round-trip through the bridge", (t) => {
  const { call } = activateBackend(t);
  const defaults = call("getSettings");
  assert.equal(defaults.telemetry, false);
  assert.equal(defaults.experiments, false);
  const next = call("setSettings", { palimpsestFolder: "/books", telemetry: true });
  assert.equal(next.palimpsestFolder, "/books");
  assert.deepEqual(call("getSettings"), next);
});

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

/** Activate the real backend against a mock host ctx over a temp data dir. */
function activateBackend(t) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "pc-backend-"));
  t.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
  const registrations = { questionTypes: [], tools: [], instructions: [], handles: new Map() };
  const ctx = {
    dataDirectory,
    cleanup() {},
    handle: (name, fn) => { registrations.handles.set(name, fn); return () => registrations.handles.delete(name); },
    registerQuestionType: (def) => { registrations.questionTypes.push(def); return () => {}; },
    registerTools: (contribution) => { registrations.tools.push(contribution); return () => {}; },
    registerInstructions: (contribution) => { registrations.instructions.push(contribution); return () => {}; },
    learning: { getSession: () => null, listSessions: () => [], readGraphFile: () => [], directory: dataDirectory },
  };
  const backend = require("../dist/backend.cjs");
  const cleanup = backend.activate(ctx);
  t.after(cleanup);
  const call = (name, input) => {
    const fn = registrations.handles.get(name);
    if (!fn) throw new Error(`handle not registered: ${name}`);
    return fn(input);
  };
  return { ctx, registrations, call, dataDirectory };
}

function importFixture(call) {
  const dataBase64 = fs.readFileSync(FIXTURE).toString("base64");
  return call("importHpub", { name: "tiny-book.hpub", dataBase64 });
}

test("backend registers exactly one question type, teacher tools, and instructions", (t) => {
  const { registrations } = activateBackend(t);
  assert.equal(registrations.questionTypes.length, 1);
  assert.equal(registrations.questionTypes[0].id, "palimpsest-check");
  assert.equal(registrations.questionTypes[0].contractVersion, 1);
  assert.equal(registrations.questionTypes[0].showThinking, true);
  assert.ok(registrations.questionTypes[0].teach?.toolName, "teach posing tool required");
  assert.equal(registrations.tools.length, 1);
  assert.equal(registrations.tools[0].agents[0], "teacher");
  assert.equal(registrations.instructions.length, 1);
  assert.match(registrations.instructions[0].text, /no quiz wall/i);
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
  assert.equal(typeof grading.passage, "string", "page-cited counterexample passage is supplied for the teacher");
  const events = fs.readFileSync(path.join(dataDirectory, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const attempt = events.find((event) => event.type === "lesson.attempt");
  assert.ok(attempt, "lesson.attempt event must be appended");
  assert.equal(attempt.payload.answer, "beta");
  assert.equal(attempt.payload.confidence, "sure");
  assert.equal(attempt.payload.matchedHypothesisId, "tiny:opens-with-beta");
  const diagnosis = events.find((event) => event.type === "lesson.diagnosis");
  assert.equal(diagnosis.payload.matchedHypothesisId, "tiny:opens-with-beta");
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
  const recorded = await tools[0].execute("id-2", { capability: "can name the opening letter of the book" });
  assert.match(recorded.details.evidence.capabilities.at(-1).statement, /opening letter/);
  const closed = await tools[0].execute("id-3", { sessionEnded: true, capabilities: ["can name the opening letter of the book"] });
  assert.equal(closed.details.imported, true);
  const events = fs.readFileSync(path.join(dataDirectory, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.ok(events.some((event) => event.type === "capability.gained"));
  assert.ok(events.some((event) => event.type === "lesson.session_ended"));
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

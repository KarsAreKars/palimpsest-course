import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";

import { activate } from "../dist/main.js";

/** Mock host ctx recording registrations (pattern: host examples/plugins/example-ui.test.js). */
function fixture(t) {
  const { document, window } = parseHTML("<html><body></body></html>");
  const previous = globalThis.document;
  globalThis.document = document;
  t.after(() => { globalThis.document = previous; });
  const registrations = { views: [], actions: [], placements: [], settings: [], renderers: [], opened: [], calls: [] };
  const pluginSettings = { palimpsestFolder: "", telemetry: false, experiments: false };
  const ctx = {
    registerView: (view) => registrations.views.push(view),
    registerAction: (action) => registrations.actions.push(action),
    placeAction: (placement) => registrations.placements.push(placement),
    registerSettings: (initial) => {
      const handle = {
        rows: initial.rows,
        update(next) { this.rows = next.rows; },
        dispose() { this.disposed = true; },
      };
      registrations.settings.push(handle);
      return handle;
    },
    registerQuestionRenderer: (renderer) => registrations.renderers.push(renderer),
    call: async (name, input) => {
      registrations.calls.push({ name, input });
      if (name === "setSettings") { Object.assign(pluginSettings, input); return { ...pluginSettings }; }
      if (name === "getSettings") return { ...pluginSettings };
      return { imported: false };
    },
    app: { openView: (id) => registrations.opened.push(id), openSettings: () => {} },
    ui: {
      mountMarkdown: () => ({ dispose: () => {}, update: () => {} }),
      mountTree: () => ({ dispose: () => {}, update: () => {} }),
      mountBadge: () => ({ dispose: () => {}, update: () => {} }),
    },
  };
  return { ctx, registrations, document, window, container: document.createElement("div"), controller: new AbortController() };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("activates, registers one view, actions with placements, settings, and the question renderer", (t) => {
  const { ctx, registrations: r } = fixture(t);
  const cleanup = activate(ctx);
  assert.equal(r.views.length, 1);
  assert.equal(r.views[0].id, "course");
  assert.ok(r.actions.length >= 1);
  assert.ok(r.placements.length >= 1);
  assert.ok(r.placements.some((p) => p.location === "sidebar"));
  assert.ok(r.settings.length === 1 && Array.isArray(r.settings[0].rows));
  assert.deepEqual(r.settings[0].rows.map((row) => row.key), ["palimpsestFolder", "telemetry", "experiments"]);
  assert.equal(r.renderers.length, 1);
  assert.equal(r.renderers[0].id, "palimpsest-check");
  assert.deepEqual(r.renderers[0].supportedContractVersions, [1]);
  assert.equal(typeof cleanup, "function");
  cleanup();
});

test("settings toggles persist through the backend and republish through the widget handle", async (t) => {
  const { ctx, registrations: r } = fixture(t);
  const cleanup = activate(ctx);
  const handle = r.settings[0];
  const telemetry = handle.rows.find((row) => row.key === "telemetry");
  await telemetry.onChange(true);
  assert.ok(r.calls.some((call) => call.name === "setSettings" && call.input.telemetry === true));
  assert.equal(handle.rows.find((row) => row.key === "telemetry").value, true);
  cleanup();
});

test("view mounts an open-and-begin surface with no quiz or diagnostic chrome", async (t) => {
  const { ctx, registrations: r, container, controller } = fixture(t);
  activate(ctx);
  const cleanup = r.views[0].mount(container, controller.signal);
  for (let i = 0; i < 50 && !/Open a book/.test(container.textContent); i++) await flush();
  const text = container.textContent;
  assert.match(text, /Open a book, begin the course/);
  assert.ok(container.querySelector('input[type="file"][accept=".hpub"]'), "native .hpub file input");
  assert.match(text, /Discover Palimpsest books/);
  assert.doesNotMatch(text, /placement test|diagnostic wall|scorecard|streak/i);
  controller.abort();
  if (typeof cleanup === "function") cleanup();
  assert.equal(container.childElementCount, 0);
});

test("answer editor follows the controlled state machine: empty → unready → ready", async (t) => {
  const { ctx, registrations: r, container, controller, window } = fixture(t);
  activate(ctx);
  const renderer = r.renderers[0];
  const publications = [];
  const context = {
    input: { question: "Which letter opens the book?", payload: { prompt: "Which letter opens the book?", anchor: { page: 1, md_char_start: 0, md_char_end: 90 } } },
    chatId: "chat-1", questionId: "q-1", contractVersion: 1, variant: "teach",
    signal: controller.signal,
    onChange: (state) => publications.push(state),
  };
  const handle = await renderer.mountAnswerEditor(container, context);
  assert.equal(typeof handle.update, "function");
  assert.equal(typeof handle.focus, "function");
  assert.equal(typeof handle.dispose, "function");

  const textarea = container.querySelector("textarea");
  textarea.value = "beta";
  textarea.dispatchEvent(new window.Event("input"));
  await flush();
  assert.deepEqual(publications.at(-1), { status: "unready", value: { answer: "beta", confidence: null } }, "answer without confidence is unready");

  const guessing = [...container.querySelectorAll("button")].find((b) => b.textContent === "Guessing");
  guessing.click();
  await flush();
  assert.deepEqual(publications.at(-1), { status: "ready", value: { answer: "beta", confidence: "guessing" } });

  handle.update({ answer: { status: "ready", value: { answer: "beta", confidence: "guessing" } }, active: false });
  assert.equal(textarea.disabled, true);
  handle.focus();
  handle.dispose();
  assert.equal(container.childElementCount, 0);
});

test("answered view shows the exact answer, confidence, outcome, badge, and source-page deep link", async (t) => {
  const { ctx, registrations: r, container, controller } = fixture(t);
  const calls = [];
  ctx.call = async (name) => { calls.push(name); return { imported: true, bookHash: "deadbeef" }; };
  activate(ctx);
  const renderer = r.renderers[0];
  const context = {
    input: { question: "q", payload: { prompt: "q", anchor: { page: 1, md_char_start: 0, md_char_end: 90 } } },
    chatId: "chat-1", questionId: "q-1", contractVersion: 1, variant: "teach",
    answer: { answer: "beta", confidence: "guessing" },
    grading: { result: { matchedHypothesisId: "tiny:opens-with-beta", highConfidenceError: false, fallback: false } },
    signal: controller.signal,
  };
  const cleanup = await renderer.mountAnswered(container, context);
  const text = container.textContent;
  assert.match(text, /beta/);
  assert.match(text, /guessing/);
  assert.match(text, /known wrong reading/);
  const link = container.querySelector("a.pc-source-link");
  assert.equal(link.getAttribute("href"), "readest://book/deadbeef?page=1");
  assert.deepEqual(calls, ["getSettings", "courseState"]); // settings hydration + source lookup
  if (typeof cleanup === "function") cleanup();
});

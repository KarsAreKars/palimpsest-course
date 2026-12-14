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
  const registrations = { views: [], actions: [], placements: [], settings: [], renderers: [], opened: [], createdSessions: [], openedSessions: [], calls: [], composers: [], modelPickers: [], notifications: [] };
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
      if (name === "listBooks") return { books: [] };
      return { imported: false };
    },
    app: {
      openView: (id) => registrations.opened.push(id),
      openSettings: () => {},
      openSession: (id) => registrations.openedSessions.push(id),
    },
    onNotification: (listener) => {
      registrations.notifications.push(listener);
      return () => registrations.notifications.splice(registrations.notifications.indexOf(listener), 1);
    },
    onResync: () => () => {},
    ui: {
      mountMarkdown: (container, props) => {
        container.textContent = props.text;
        return { dispose: () => {}, update: () => {} };
      },
      mountTree: () => ({ dispose: () => {}, update: () => {} }),
      mountBadge: () => ({ dispose: () => {}, update: () => {} }),
      mountStandardComposer: (container, props) => {
        const handle = {
          props,
          update(next) { this.props = { ...this.props, ...next }; },
          dispose() { this.disposed = true; },
        };
        registrations.composers.push(handle);
        container.append(document.createElement("div"));
        return handle;
      },
      mountModelPicker: (container, props) => {
        const handle = {
          props,
          update(next) { this.props = { ...this.props, ...next }; },
          dispose() { this.disposed = true; },
        };
        registrations.modelPickers.push(handle);
        return handle;
      },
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

test("question renderer uses the full top-level learner question", (t) => {
  const { ctx, registrations: r, container } = fixture(t);
  const cleanup = activate(ctx);
  const dispose = r.renderers[0].mountQuestion(container, {
    input: { question: "Which percentage is probably, and which is approximately?", payload: { prompt: "⟦" } },
  });
  assert.match(container.textContent, /Which percentage is probably/);
  assert.doesNotMatch(container.textContent, /^⟦$/);
  dispose?.();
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
  for (let i = 0; i < 50 && !/Course library/.test(container.textContent); i++) await flush();
  const text = container.textContent;
  assert.match(text, /Course library/);
  assert.ok(container.querySelector('input[type="file"][accept=".hpub"]'), "native .hpub file input");
  assert.doesNotMatch(text, /Discover from configured folder/, "discovery is quiet and hidden until a folder is configured");
  assert.doesNotMatch(text, /placement test|diagnostic wall|scorecard|streak/i);
  controller.abort();
  if (typeof cleanup === "function") cleanup();
  assert.equal(container.childElementCount, 0);
});

test("choosing one hpub imports and opens a native Teaching chat with the book start input", async (t) => {
  const { ctx, registrations: r, container, controller, window } = fixture(t);
  let imported = false;
  ctx.app.createSession = async (input) => {
    r.createdSessions.push(input);
    return { id: "native-teach-1" };
  };
  ctx.call = async (name, input) => {
    r.calls.push({ name, input });
    if (name === "getSettings") return { palimpsestFolder: "", telemetry: false, experiments: false };
    if (name === "listBooks") return { books: [] };
    if (name === "importHpub") { imported = true; return { bookHash: "a".repeat(64), title: "Tiny Book", sectionCount: 3 }; }
    if (name === "courseState") return imported
      ? { imported: true, bookHash: "a".repeat(64), title: "Tiny Book", current: { sectionId: "s1", heading: "The Claim" }, route: [] }
      : { imported: false };
    if (name === "nativeSessionState") return { sessionId: null };
    if (name === "registerNativeSession") return input;
    throw new Error(`unexpected call ${name}`);
  };
  activate(ctx);
  r.views[0].mount(container, controller.signal);
  for (let i = 0; i < 30 && !container.querySelector('input[type="file"]'); i++) await flush();
  const input = container.querySelector('input[type="file"]');
  Object.defineProperty(input, "files", { value: [{ name: "tiny.hpub", arrayBuffer: async () => new TextEncoder().encode("hpub").buffer }] });
  input.dispatchEvent(new window.Event("change"));
  for (let i = 0; i < 50 && r.openedSessions.length === 0; i++) await flush();
  assert.deepEqual(r.createdSessions, [{
    kind: "teach",
    title: "Tiny Book",
    input: "Start my Palimpsest course on Tiny Book.",
  }]);
  assert.deepEqual(r.openedSessions, ["native-teach-1"]);
  assert.deepEqual(r.calls.filter((call) => ["importHpub", "courseState"].includes(call.name)).map((call) => call.name), ["courseState", "importHpub", "courseState"]);
  assert.equal(r.calls.some((call) => ["startCourse", "courseAgentState"].includes(call.name)), false, "native launch never uses the managed fallback");
  assert.equal(r.composers.length, 0, "native launch mounts no second composer");
  assert.equal(r.modelPickers.length, 0, "native session setup stays in the host");
  assert.equal(container.querySelector(".pc-transcript"), null, "native launch mounts no transcript");
  assert.match(container.textContent, /Your Teaching chat is open/);
  controller.abort();
});

test("resuming an imported book creates once and then reopens the same native chat", async (t) => {
  const { ctx, registrations: r, container, controller } = fixture(t);
  let nativeSessionId = null;
  ctx.app.createSession = async (input) => {
    r.createdSessions.push(input);
    return { id: "native-teach-resume" };
  };
  ctx.call = async (name, input) => {
    r.calls.push({ name, input });
    if (name === "getSettings") return { palimpsestFolder: "" };
    if (name === "courseState") return { imported: true, bookHash: "d".repeat(64), title: "Saved Book", current: null, route: [] };
    if (name === "listBooks") return { books: [{ bookHash: "d".repeat(64), title: "Saved Book", current: null, nativeSessionId }] };
    if (name === "selectBook") return { imported: true, bookHash: "d".repeat(64), title: "Saved Book", current: null, route: [] };
    if (name === "nativeSessionState") return { sessionId: nativeSessionId };
    if (name === "registerNativeSession") { nativeSessionId = input.sessionId; return input; }
    throw new Error(`unexpected call ${name}`);
  };
  activate(ctx);
  r.views[0].mount(container, controller.signal);
  for (let i = 0; i < 50 && !container.querySelector(".pc-book-row"); i++) await flush();
  assert.equal(r.createdSessions.length, 0, "opening the plugin only shows the library");
  [...container.querySelectorAll("button")].find((button) => button.textContent === "Start course").click();
  for (let i = 0; i < 50 && r.openedSessions.length === 0; i++) await flush();
  assert.deepEqual(r.createdSessions, [{
    kind: "teach",
    title: "Saved Book",
    input: "Start my Palimpsest course on Saved Book.",
  }]);
  assert.deepEqual(r.openedSessions, ["native-teach-resume"]);
  controller.abort();

  const secondController = new AbortController();
  const secondContainer = document.createElement("div");
  r.views[0].mount(secondContainer, secondController.signal);
  for (let i = 0; i < 50 && !secondContainer.querySelector(".pc-book-row"); i++) await flush();
  assert.equal(r.openedSessions.length, 1, "opening the library does not reopen a chat automatically");
  [...secondContainer.querySelectorAll("button")].find((button) => button.textContent === "Resume course").click();
  for (let i = 0; i < 50 && r.openedSessions.length < 2; i++) await flush();
  assert.equal(r.createdSessions.length, 1, "clicking the plugin again never creates another chat");
  assert.deepEqual(r.openedSessions, ["native-teach-resume", "native-teach-resume"]);
  assert.equal(r.calls.some((call) => ["startCourse", "courseAgentState"].includes(call.name)), false);
  assert.equal(secondContainer.querySelector(".pc-composer"), null);
  secondController.abort();
});

test("missing model keeps the import and host picker resumes the same start request", async (t) => {
  const { ctx, registrations: r, container, controller } = fixture(t);
  const starts = [];
  ctx.call = async (name, input) => {
    if (name === "getSettings") return { palimpsestFolder: "" };
    if (name === "courseState") return { imported: true, bookHash: "b".repeat(64), title: "Saved Book", current: null, route: [] };
    if (name === "listBooks") return { books: [{ bookHash: "b".repeat(64), title: "Saved Book", current: null, nativeSessionId: null }] };
    if (name === "selectBook") return { imported: true, bookHash: "b".repeat(64), title: "Saved Book", current: null, route: [] };
    if (name === "courseAgentState") return { agentId: null, snapshot: null };
    if (name === "startCourse") {
      starts.push(input);
      if (starts.length === 1) return { needsModelSetup: true, bookHash: input.bookHash };
      return { needsModelSetup: false, bookHash: input.bookHash, agentId: "agent-2", model: input.model, snapshot: { id: "agent-2", status: "idle", pending: [], messages: [] } };
    }
    throw new Error(`unexpected call ${name}`);
  };
  activate(ctx);
  r.views[0].mount(container, controller.signal);
  for (let i = 0; i < 50 && !container.querySelector(".pc-book-row"); i++) await flush();
  [...container.querySelectorAll("button")].find((button) => button.textContent === "Start course").click();
  for (let i = 0; i < 50 && r.modelPickers.length === 0; i++) await flush();
  assert.match(container.textContent, /Your book is ready/);
  assert.equal(r.modelPickers.length, 1, "host model picker is used");
  r.modelPickers[0].props.onChange({ provider: "fixture", id: "chosen-model" });
  const open = [...container.querySelectorAll("button")].find((button) => button.textContent === "Open the course");
  assert.equal(open.disabled, false);
  open.click();
  for (let i = 0; i < 50 && starts.length < 2; i++) await flush();
  assert.equal(starts[1].requestId, starts[0].requestId);
  assert.deepEqual(starts[1].model, { provider: "fixture", id: "chosen-model" });
  assert.equal(starts[1].bookHash, "b".repeat(64));
  controller.abort();
});

test("a provider failure after mount exposes Retry without replacing the saved conversation", async (t) => {
  const { ctx, registrations: r, container, controller } = fixture(t);
  let status = "idle";
  let retryInput;
  const base = { imported: true, bookHash: "c".repeat(64), title: "Saved Book", current: null, route: [] };
  ctx.call = async (name, input) => {
    if (name === "getSettings") return { palimpsestFolder: "" };
    if (name === "courseState") return base;
    if (name === "listBooks") return { books: [{ bookHash: base.bookHash, title: base.title, current: null, nativeSessionId: null }] };
    if (name === "selectBook") return base;
    if (name === "courseAgentState") return {
      bookHash: base.bookHash, agentId: "agent-3", model: { provider: "fixture", id: "course-model" }, openingAccepted: true,
      snapshot: { id: "agent-3", status, error: status === "error" ? "provider offline" : undefined, pending: [], messages: [{ role: "assistant", content: "⟦book p.1⟧ Saved opening" }] },
    };
    if (name === "startCourse") { retryInput = input; return { ...base, needsModelSetup: false, agentId: "agent-3", model: { provider: "fixture", id: "course-model" }, snapshot: { id: "agent-3", status: "running", pending: [], messages: [] } }; }
    throw new Error(`unexpected call ${name}`);
  };
  activate(ctx);
  r.views[0].mount(container, controller.signal);
  for (let i = 0; i < 50 && !container.querySelector(".pc-book-row"); i++) await flush();
  [...container.querySelectorAll("button")].find((button) => button.textContent === "Start course").click();
  for (let i = 0; i < 50 && !container.querySelector(".pc-transcript"); i++) await flush();
  const retry = [...container.querySelectorAll("button")].find((button) => button.textContent === "Retry conversation");
  assert.equal(retry.hidden, true);
  status = "error";
  for (const listener of r.notifications) listener({ topic: "agents-changed" });
  for (let i = 0; i < 50 && retry.hidden; i++) await flush();
  assert.equal(retry.hidden, false);
  assert.match(container.textContent, /provider offline/);
  assert.match(container.textContent, /Saved opening/);
  retry.click();
  for (let i = 0; i < 50 && !retryInput; i++) await flush();
  assert.equal(retryInput.retry, true);
  assert.equal(retryInput.bookHash, base.bookHash);
  controller.abort();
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
  let parentKeydownCalls = 0;
  container.addEventListener("keydown", () => { parentKeydownCalls += 1; });
  const space = new window.Event("keydown", { bubbles: true, cancelable: true });
  Object.defineProperties(space, { key: { value: " " }, code: { value: "Space" } });
  textarea.dispatchEvent(space);
  assert.equal(parentKeydownCalls, 0, "Space stays inside the answer editor");
  assert.equal(space.defaultPrevented, false, "the literal space character is not suppressed");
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

test("answered view shows answer, confidence, outcome and badge without a broken source link", async (t) => {
  const { ctx, registrations: r, container, controller } = fixture(t);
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
  assert.equal(container.querySelector("a.pc-source-link"), null);
  assert.doesNotMatch(text, /Open page/);
  if (typeof cleanup === "function") cleanup();
});

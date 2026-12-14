/** Host-level course smoke in a disposable LearnHarness profile.
 *  Import through the real plugin bridge, prove the older-host managed fallback
 *  (needsModelSetup, stable retry, create → send → course_state → grounded
 *  opening, reload), then exercise the native Teaching launcher in a real
 *  browser with the public createSession/openSession contract mocked.
 *
 *  Usage: node scripts/host-smoke.mjs <path-to-learnharness-checkout>
 *         [--browser "/path/to/browser"] [--keep-home]
 *
 *  No native chat endpoint, private chat API, credentials, or upstream writes. */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const require = createRequire(path.join(REPO, "package.json"));
const args = process.argv.slice(2);
const HOST = path.resolve(args[0] ?? "");
const BROWSER = args.includes("--browser") ? args[args.indexOf("--browser") + 1] : "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
const KEEP_HOME = args.includes("--keep-home");
const FIXTURE = path.join(REPO, "fixtures", "tiny-book.hpub");
const MODEL = "course-fixture";
const START_REQUEST = "host-smoke-open-tiny-v1";
const providerRequests = [];
let providerBase = null;

const log = (message) => console.log(`[host-smoke] ${message}`);
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once("error", reject).once("listening", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  }).listen(0, "127.0.0.1");
});

function startLoopbackProvider() {
  const server = http.createServer((req, res) => {
    const body = [];
    req.on("data", (chunk) => body.push(chunk));
    req.on("end", () => {
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model", created: 0, owned_by: "loopback" }] }));
        return;
      }
      if (req.url !== "/v1/chat/completions") { res.writeHead(404); res.end(); return; }
      const input = JSON.parse(Buffer.concat(body).toString("utf8"));
      providerRequests.push({ model: input.model, toolNames: (input.tools ?? []).map((tool) => tool.function?.name), messages: input.messages });
      const last = input.messages.at(-1);
      const lastTool = last?.role === "tool" ? { callId: last.tool_call_id, name: last.name } : null;
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const chunk = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
        id: "chatcmpl-pc-" + providerRequests.length, object: "chat.completion.chunk", created: 1, model: input.model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n");
      chunk({ role: "assistant" });
      if (lastTool?.callId === "pc_ground_1") {
        chunk({ role: "assistant", content: "⟦book p.1⟧ Opening plan for Section 1: The Claim\n1. Read the claim together.\n2. Apply it to one small example.\nWhat do you predict the opening letter means here?" });
        chunk({}, "stop");
      } else {
        chunk({ role: "assistant", tool_calls: [{ index: 0, id: "pc_ground_1", type: "function", function: { name: "course_state", arguments: "{}" } }] });
        chunk({}, "tool_calls");
      }
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      providerBase = "http://127.0.0.1:" + server.address().port + "/v1";
      resolve(server);
    });
  });
}

async function json(url, method = "GET", body, headers = {}) {
  const response = await fetch(url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const payload = await response.json().catch(() => null);
  return { status: response.status, payload };
}

async function waitFor(fn, { timeoutMs = 120000, intervalMs = 400, label = "condition" } = {}) {
  const start = Date.now();
  for (;;) {
    try { const value = await fn(); if (value) return value; } catch { /* keep polling */ }
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pc-managed-smoke-"));
const data = path.join(home, "data");
fs.mkdirSync(data, { recursive: true });
const port = await freePort();
const origin = `http://localhost:${port}`;
let serverProcess = null;
let provider = null;
let browser = null;
let failed = false;
let serverLogTail = "";

try {
  log(`disposable home: ${home}`);
  fs.mkdirSync(path.join(data, "plugins"), { recursive: true });
  const install = spawn(process.execPath, [path.join(REPO, "scripts", "install-plugin-local.mjs"), path.join(data, "plugins")], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  let installOut = "";
  install.stdout.on("data", (d) => { installOut += d; });
  install.stderr.on("data", (d) => { installOut += d; });
  const installCode = await new Promise((resolve) => install.on("exit", resolve));
  if (installCode !== 0) throw new Error("install:local failed: " + installOut);

  provider = await startLoopbackProvider();
  log(`loopback provider: ${providerBase}`);
  const startCommand = process.env.LH_HOST_START_COMMAND?.trim().split(/\s+/) ?? ["npm", "run", "dev"];
  serverProcess = spawn(startCommand[0], startCommand.slice(1), {
    cwd: HOST,
    env: { ...process.env, LH_DATA_DIR: data, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"], detached: true,
  });
  const remember = (d) => { serverLogTail = (serverLogTail + d).slice(-5000); };
  serverProcess.stdout.on("data", remember);
  serverProcess.stderr.on("data", remember);
  await waitFor(async () => (await fetch(origin + "/api/plugins")).ok, { timeoutMs: 300000, intervalMs: 1000, label: "host boot" });
  assert.equal((await json(origin + "/api/plugins", "PUT", { enabled: true })).status, 200);
  assert.equal((await json(origin + "/api/plugins/palimpsest-course", "PUT", { enabled: true })).status, 200);
  log("plugin enabled; backend activated");

  const call = async (operation, input) => {
    const { status, payload } = await json(origin + "/api/plugins/palimpsest-course/call", "POST", { operation, input });
    if (status !== 200) throw new Error(`${operation}: ${status}: ${JSON.stringify(payload)}`);
    return payload.result;
  };

  const imported = await call("importHpub", { name: "tiny-book.hpub", dataBase64: fs.readFileSync(FIXTURE).toString("base64") });
  assert.equal(imported.title, "Tiny Book");
  const blocked = await call("startCourse", { bookHash: imported.bookHash, requestId: START_REQUEST });
  assert.equal(blocked.needsModelSetup, true, "no strong default must not choose a silent fallback");
  assert.equal((await call("courseAgentState", { bookHash: imported.bookHash })).agentId, null);
  assert.ok(fs.existsSync(path.join(data, "plugins", "palimpsest-course", "data", "books", imported.bookHash, "content.md")), "missing-model path retains import");
  log("needsModelSetup verified; imported book retained with no agent");

  const providerGet = await fetch(origin + "/api/custom-provider");
  const configured = await json(origin + "/api/custom-provider", "POST", { baseUrl: providerBase, authMode: "keyless" }, { "if-match": providerGet.headers.get("etag") ?? "", origin });
  assert.equal(configured.status, 200, JSON.stringify(configured.payload));
  const modelSettings = await json(origin + "/api/settings/models", "PUT", { strong: { model: { provider: "custom", id: MODEL } } });
  assert.equal(modelSettings.status, 200, JSON.stringify(modelSettings.payload));
  log("host strong-model default configured to keyless loopback");

  const started = await call("startCourse", { bookHash: imported.bookHash, requestId: START_REQUEST, retry: true });
  assert.equal(started.needsModelSetup, false);
  assert.ok(started.agentId);
  const opened = await waitFor(async () => {
    const current = await call("courseAgentState", { bookHash: imported.bookHash });
    return current.snapshot?.messages?.some((message) => message.role === "assistant" && JSON.stringify(message.content).includes("Opening plan")) ? current : null;
  }, { label: "grounded managed opening" });
  const toolMessage = opened.snapshot.messages.find((message) => message.role === "toolResult");
  assert.equal(toolMessage.toolName, "course_state");
  assert.equal(toolMessage.details.section.id, "section-1-the-claim");
  assert.ok(toolMessage.details.sectionAnchors.length > 0);
  const opening = opened.snapshot.messages.find((message) => message.role === "assistant" && JSON.stringify(message.content).includes("Opening plan"));
  assert.match(JSON.stringify(opening.content), /⟦book p\.1⟧ Opening plan/);
  assert.equal(providerRequests[0].toolNames.includes("course_state"), true);
  assert.equal(providerRequests.length, 2, "one grounding call and one grounded opening");
  log("import → create → send → course_state → grounded opening verified");

  const resumed = await call("startCourse", { bookHash: imported.bookHash, requestId: START_REQUEST });
  assert.equal(resumed.agentId, started.agentId);
  assert.equal(providerRequests.length, 2, "same start request never repeats model work");
  assert.equal(resumed.snapshot.messages.filter((message) => message.role === "user").length, 1);

  const puppeteer = createRequire(path.join(HOST, "package.json"))("puppeteer-core");
  browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage();
  page.on("pageerror", (error) => log(`browser pageerror: ${error.message}`));
  page.on("console", (message) => { if (["error", "warning"].includes(message.type())) log(`browser ${message.type()}: ${message.text()}`); });
  page.on("framenavigated", (frame) => log(`browser navigated: ${frame.url()}`));
  await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 60000 });
  // Next dev can navigate during initial hydration; let that settle before
  // evaluating the plugin mount in the page context.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const nativeLaunch = await page.evaluate(async (assetUrl) => {
    const { activate } = await import(assetUrl);
    const createdSessions = [];
    const openedSessions = [];
    const calls = [];
    let courseView;
    let nativeSessionId = null;
    const ctx = {
      registerView(view) { courseView = view; },
      registerAction() {},
      placeAction() {},
      registerSettings() { return { update() {}, dispose() {} }; },
      registerQuestionRenderer() { return () => {}; },
      async call(name, input) {
        calls.push(name);
        if (name === "getSettings") return { palimpsestFolder: "", telemetry: false, experiments: false };
        if (name === "courseState") return { imported: true, bookHash: "native-smoke-book", title: "Tiny Book", current: null, route: [] };
        if (name === "listBooks") return { books: [{ bookHash: "native-smoke-book", title: "Tiny Book", current: null, nativeSessionId }] };
        if (name === "selectBook") return { imported: true, bookHash: "native-smoke-book", title: "Tiny Book", current: null, route: [] };
        if (name === "nativeSessionState") return { sessionId: nativeSessionId };
        if (name === "registerNativeSession") { nativeSessionId = input.sessionId; return input; }
        throw new Error(`native launcher used managed fallback call: ${name}`);
      },
      app: {
        async createSession(input) {
          createdSessions.push(input);
          return { id: "native-teaching-smoke" };
        },
        openSession(id) { openedSessions.push(id); },
      },
      onNotification() { return () => {}; },
      onResync() { return () => {}; },
    };
    const deactivate = activate(ctx);
    const container = document.createElement("div");
    document.body.append(container);
    const controller = new AbortController();
    const unmount = courseView.mount(container, controller.signal);
    for (let i = 0; i < 100 && !container.querySelector(".pc-book-row"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const start = [...container.querySelectorAll("button")].find((button) => /^(Start|Resume) course$/.test(button.textContent));
    if (!start) throw new Error("native library did not render its Start course action");
    start.click();
    for (let i = 0; i < 100 && openedSessions.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const result = {
      createdSessions,
      openedSessions,
      calls,
      hasTranscript: Boolean(container.querySelector(".pc-transcript")),
      hasComposer: Boolean(container.querySelector(".pc-composer")),
      confirmation: container.textContent,
    };
    controller.abort();
    if (typeof unmount === "function") unmount();
    deactivate?.();
    container.remove();
    return result;
  }, `${origin}/api/plugins/palimpsest-course/assets/main.js?native-smoke=${Date.now()}`);
  assert.deepEqual(nativeLaunch.createdSessions, [{
    kind: "teach",
    title: "Tiny Book",
    input: "Start my Palimpsest course on Tiny Book.",
  }]);
  assert.deepEqual(nativeLaunch.openedSessions, ["native-teaching-smoke"]);
  assert.equal(nativeLaunch.calls.some((name) => ["startCourse", "courseAgentState"].includes(name)), false);
  assert.equal(nativeLaunch.hasTranscript, false);
  assert.equal(nativeLaunch.hasComposer, false);
  assert.match(nativeLaunch.confirmation, /Your Teaching chat is open/);
  log("real browser created then opened a mocked native Teaching session; no plugin conversation UI mounted");
  await browser.close();
  browser = null;

  assert.equal((await json(origin + "/api/plugins/palimpsest-course", "PUT", { enabled: false })).status, 200);
  assert.equal((await json(origin + "/api/plugins/palimpsest-course", "PUT", { enabled: true })).status, 200);
  const reloaded = await call("startCourse", { bookHash: imported.bookHash, requestId: START_REQUEST });
  assert.equal(reloaded.agentId, started.agentId, "activation reload resumes the persisted managed agent");
  assert.equal(providerRequests.length, 2, "reload does not resend the opening");
  log("disable/enable reload re-registered definitions and resumed without duplicate work");

  const nativeChats = path.join(data, "chats");
  assert.equal(fs.existsSync(nativeChats) && fs.readdirSync(nativeChats).length > 0, false, "managed course never writes native chats");
  assert.ok(fs.existsSync(path.join(data, "plugins", "palimpsest-course", "data", "agents")), "host owns persistent managed-agent records");

  // Real public host operation, not the browser mock above: create a native
  // Teaching chat with an opening turn through the same plugin transport.
  const nativeCreated = await json(origin + "/api/plugins/palimpsest-course/sessions", "POST", {
    kind: "teach",
    title: "Native Teaching Smoke",
    input: "Start my Palimpsest course on Tiny Book.",
  });
  assert.equal(nativeCreated.status, 200, JSON.stringify(nativeCreated.payload));
  assert.match(nativeCreated.payload.id, /^chat_/);
  const nativeRecords = fs.existsSync(nativeChats) ? fs.readdirSync(nativeChats) : [];
  assert.equal(nativeRecords.length, 1);
  assert.ok(nativeRecords[0].startsWith(nativeCreated.payload.id));
  log("public createSession created a real native Teaching record with opening input");

  assert.equal((await json(origin + "/api/plugins/palimpsest-course", "PUT", { enabled: false })).status, 200);
  assert.ok(fs.existsSync(path.join(data, "plugins", "palimpsest-course", "data", "course.json")), "disable preserves course mapping");
  log(`PASS — provider requests: ${providerRequests.length}; managed agent: ${started.agentId}`);
} catch (error) {
  failed = true;
  console.error("\n[host-smoke] FAILED:", error?.stack ?? error);
  if (serverLogTail) console.error("[host-smoke] host log tail:\n" + serverLogTail);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (serverProcess) {
    try { process.kill(-serverProcess.pid, "SIGTERM"); } catch { try { serverProcess.kill("SIGTERM"); } catch { /* gone */ } }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    try { process.kill(-serverProcess.pid, "SIGKILL"); } catch { /* gone */ }
  }
  if (provider) provider.close();
  if (!KEEP_HOME && !failed) fs.rmSync(home, { recursive: true, force: true });
  else log(`home kept at ${home}`);
}
process.exit(failed ? 1 : 0);

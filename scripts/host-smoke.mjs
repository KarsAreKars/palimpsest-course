/** Host-level smoke test (Tier B from the plugin contract): install the built
 *  plugin into a DISPOSABLE LearnHarness profile, enable it, open a teaching
 *  session on a LOOPBACK provider (no credentials, no paid model), cause the
 *  registered teach tool to pose palimpsest-check, submit through the real
 *  browser renderer, and verify the host saved the plugin-question envelope
 *  with the exact answer — then verify the session continued.
 *
 *  Usage: node scripts/host-smoke.mjs <path-to-learnharness-checkout>
 *         [--browser "/path/to/browser"] [--keep-home]
 *
 *  Nothing upstream is modified; the host runs from its own checkout. */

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
const BROWSER = args.includes("--browser")
  ? args[args.indexOf("--browser") + 1]
  : "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
const KEEP_HOME = args.includes("--keep-home");

const FIXTURE = path.join(REPO, "fixtures", "tiny-book.hpub");
const CHAT_ID = "chat_pc_smoke";
const MODEL = "course-fixture";
const NODE_ID = "pc-node-1";

const { readZip } = require(path.join(REPO, "dist", "lib", "zip.cjs"));
const FIXTURE_MANIFEST = JSON.parse(readZip(fs.readFileSync(FIXTURE))["manifest.json"].toString("utf8"));
const PAGE1_ANCHOR = (({ page, md_char_start, md_char_end }) => ({ page, md_char_start, md_char_end }))(FIXTURE_MANIFEST.alignment[0]);

const log = (message) => console.log(`[host-smoke] ${message}`);
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once("error", reject).once("listening", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  }).listen(0, "127.0.0.1");
});

/** ---------- loopback provider: a scripted OpenAI-compatible server -------- */
const providerRequests = [];
let providerBase = null;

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
      providerRequests.push({ model: input.model, toolNames: (input.tools ?? []).map((tool) => tool.function?.name) });
      const last = input.messages.at(-1);
      const lastTool = last?.role === "tool" ? { callId: last.tool_call_id, name: last.name } : null;
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const chunk = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
        id: "chatcmpl-pc-" + providerRequests.length, object: "chat.completion.chunk", created: 1, model: input.model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n");
      const tool = (callId, name, args) => {
        chunk({ role: "assistant", tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
        chunk({}, "tool_calls");
      };
      const text = (content) => { chunk({ role: "assistant", content }); chunk({}, "stop"); };
      chunk({ role: "assistant" });
      if (lastTool?.callId === "pc_pose_1") {
        // The saved answer + grading reached the model: settle + close the session.
        tool("pc_call_state_2", "course_state", { sessionEnded: true, capabilities: ["can name the opening letter of the book"] });
      } else if (lastTool?.callId === "pc_call_state_2") {
        text("⟦book p.1⟧ This concept isn't stable yet — the reading named itself, and the counterexample is the first line of the book. You can now name the opening letter; that is the capability gained. The route moves to Section 2 when you are ready.");
      } else if (lastTool?.callId === "pc_call_state_1") {
        // course_state result in context: pose the one in-flow check.
        text("Let me check where you are. ");
        tool("pc_pose_1", "palimpsest_check", {
          type: "check", nodeId: NODE_ID,
          question: "Which letter opens Section 1 of Tiny Book?",
          payload: {
            conceptSlug: "section-1-the-claim", sectionId: "section-1-the-claim",
            anchor: PAGE1_ANCHOR, prompt: "Which letter opens Section 1 of Tiny Book?",
          },
        });
      } else {
        // Learner's opening message: read the course state first.
        tool("pc_call_state_1", "course_state", {});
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

/** ----------------------------- disposable home ---------------------------- */
function seedHome(home) {
  const data = path.join(home, "data");
  fs.mkdirSync(path.join(data, "chats"), { recursive: true });
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const assistant = (id, content, stopReason = "toolUse") => ({ id, role: "assistant", api: "openai-completions", provider: "custom", model: MODEL, content, stopReason, timestamp: 2, usage });
  const result = (id, toolCallId, toolName, details) => ({ id, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "Offline prerequisite completed." }], details, isError: false, timestamp: 3 });
  const tree = { nodes: [{ id: NODE_ID, title: "The Claim" }], edges: [], version: 1 };
  fs.writeFileSync(path.join(data, "chats", CHAT_ID + ".json"), JSON.stringify({
    version: 1, id: CHAT_ID, title: "Tiny Book course", tree,
    createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
    settings: { model: { provider: "custom", id: MODEL } },
    messages: [
      { id: "pc_seed_user", role: "user", content: "I want to work through Tiny Book.", timestamp: 1 },
      assistant("pc_seed_probe", [{ type: "toolCall", id: "pc_seed_probe_call", name: "probe_done", arguments: { assessment: { strands: [{ strand: "Text", assessment: "Ready for teaching." }] } } }]),
      result("pc_seed_probe_result", "pc_seed_probe_call", "probe_done", { ok: true }),
      assistant("pc_seed_plan", [{ type: "toolCall", id: "pc_seed_plan_call", name: "plan_init", arguments: { mermaid: "graph TD\n  " + NODE_ID + "[The Claim]" } }]),
      result("pc_seed_plan_result", "pc_seed_plan_call", "plan_init", { ok: true, tree }),
      { ...assistant("pc_seed_notes", [{ type: "text", text: "Offline lesson orientation: Tiny Book has three short sections." }], "stop"), stopReason: "stop" },
    ],
  }, null, 2));
  return data;
}

/** -------------------------------- helpers --------------------------------- */
async function json(url, method = "GET", body, headers = {}) {
  const response = await fetch(url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const payload = await response.json().catch(() => null);
  return { status: response.status, payload };
}

async function waitFor(fn, { timeoutMs = 120000, intervalMs = 500, label = "condition" } = {}) {
  const start = Date.now();
  for (;;) {
    try { const value = await fn(); if (value) return value; } catch { /* keep polling */ }
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** ---------------------------------- main ---------------------------------- */
const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pc-smoke-"));
const data = seedHome(home);
const port = await freePort();
const origin = `http://localhost:${port}`;
let serverProcess = null;
let provider = null;
let browser = null;
let failed = false;
let serverLogTail = "";

try {
  log(`disposable home: ${home}`);

  // 1. Install the built package into the disposable plugins directory.
  fs.mkdirSync(path.join(data, "plugins"), { recursive: true });
  const install = spawn(process.execPath, [path.join(REPO, "scripts", "install-plugin-local.mjs"), path.join(data, "plugins")], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  let installOut = "";
  install.stdout.on("data", (d) => { installOut += d; });
  install.stderr.on("data", (d) => { installOut += d; });
  const installCode = await new Promise((resolve) => install.on("exit", resolve));
  if (installCode !== 0) throw new Error("install:local failed: " + installOut);
  log(`installed: ${installOut.trim().split("\n").at(-1) ?? "ok"}`);

  // 2. Loopback provider (no credentials; bound to 127.0.0.1 only).
  provider = await startLoopbackProvider();
  log(`loopback provider: ${providerBase}`);

  // 3. Boot the host dev server against the disposable profile.
  log(`booting LearnHarness dev on ${origin} (LH_DATA_DIR=${data})…`);
  serverProcess = spawn("npm", ["run", "dev"], {
    cwd: HOST,
    env: { ...process.env, LH_DATA_DIR: data, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true, // own process group so the whole tree can be killed
  });
  const remember = (d) => { serverLogTail = (serverLogTail + d).slice(-4000); };
  serverProcess.stdout.on("data", remember);
  serverProcess.stderr.on("data", remember);
  serverProcess.on("exit", (code) => { if (code !== null && code !== 0) log(`host exited early (${code}): ${serverLogTail}`); });

  await waitFor(async () => (await fetch(origin + "/api/plugins")).ok, { timeoutMs: 300000, intervalMs: 1000, label: "host boot" });
  log("host is up");

  // 4. Discovered disabled by default; enable community execution + the plugin.
  const listing = (await json(origin + "/api/plugins")).payload;
  const entry = listing.plugins?.find((item) => item.id === "palimpsest-course");
  assert.ok(entry, "plugin must be listed");
  assert.equal(entry.enabled, false, "newly discovered plugins default to disabled");
  assert.equal((await json(origin + "/api/plugins", "PUT", { enabled: true })).status, 200);
  assert.equal((await json(origin + "/api/plugins/palimpsest-course", "PUT", { enabled: true })).status, 200);
  log("plugin enabled (backend activated)");

  const call = async (operation, input) => {
    const { status, payload } = await json(origin + "/api/plugins/palimpsest-course/call", "POST", { operation, input });
    if (status !== 200) throw new Error(`${operation}: ${status}: ${JSON.stringify(payload)}`);
    return payload.result;
  };

  // 5. Import the tiny fixture through the real bridge.
  const imported = await call("importHpub", { name: "tiny-book.hpub", dataBase64: fs.readFileSync(FIXTURE).toString("base64") });
  assert.equal(imported.title, "Tiny Book");
  assert.equal(imported.sectionCount, 3);
  assert.ok(fs.existsSync(path.join(data, "plugins", "palimpsest-course", "data", "books", imported.bookHash, "content.md")), "book unpacked under the plugin's own data dir");
  log(`imported book hash ${imported.bookHash.slice(0, 12)}…`);
  const route = (await call("courseState")).route;
  assert.equal(route.length, 3);
  assert.equal((await call("courseState")).current.sectionId, "section-1-the-claim");

  // 6. Point the host's custom provider at the loopback (keyless, like the host's own smoke).
  const providerGet = await fetch(origin + "/api/custom-provider");
  const etag = providerGet.headers.get("etag") ?? "";
  const configured = await json(origin + "/api/custom-provider", "POST",
    { baseUrl: providerBase, authMode: "keyless" },
    { "if-match": etag, origin });
  assert.equal(configured.status, 200, JSON.stringify(configured.payload));
  log("custom provider configured (keyless loopback)");

  // 7. Start the native teaching turn: the teacher calls course_state, then poses.
  const turn = await json(origin + "/api/chat", "POST", { chatId: CHAT_ID, input: { type: "text", text: "Begin the course." } });
  assert.ok([200, 202].includes(turn.status), JSON.stringify(turn.payload));
  log(`turn started (${turn.status}); waiting for the pending question…`);

  // 8. Drive the REAL browser: open the chat, answer in the plugin renderer, native Submit.
  const puppeteer = require(path.join(HOST, "package.json")) && createRequire(path.join(HOST, "package.json"))("puppeteer-core");
  browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage();
  page.on("pageerror", (error) => log(`browser pageerror: ${error.message}`));
  await page.goto(`${origin}/chat/${CHAT_ID}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise((resolve) => setTimeout(resolve, 5000)); // let the app hydrate + first-compile settle before clicking
  await page.waitForSelector('button[data-testid="teach-check-reveal"], button[data-testid="question-dock-bar"]', { timeout: 120000 });
  log("pending question dock visible; answering through the plugin renderer");

  // Trusted input only (page.click / page.keyboard): the dock's submit gate
  // requires real interaction scope, so synthetic evaluate clicks won't do.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let reveal = await page.$('button[data-testid="teach-check-reveal"]');
      if (reveal) await reveal.click();
      else {
        const bar = await page.$('button[data-testid="question-dock-bar"]');
        if (bar) await bar.click();
      }
      const textarea = await page.waitForSelector("textarea.pc-answer-input", { visible: true, timeout: 15000 });
      log("plugin answer editor mounted in the host question dock");
      await new Promise((resolve) => setTimeout(resolve, 800));
      await textarea.click();
      await page.keyboard.type("beta", { delay: 30 });
      await page.waitForFunction(() => document.querySelectorAll("button.pc-confidence-button").length === 3, { timeout: 15000 });
      const guessing = (await page.$$("button.pc-confidence-button"))[2];
      await guessing.click();
      const submitHandle = await page.waitForFunction(() => {
        const button = [...document.querySelectorAll('button[type="submit"]')].find((node) => /submit answer/i.test(node.textContent));
        return button && !button.disabled ? true : false;
      }, { timeout: 15000 });
      if (!submitHandle) throw new Error("native Submit never became ready");
      log("editor published {answer:'beta', confidence:'guessing'}; clicking the native Submit");
      await (await page.$('button[type="submit"]:not([disabled])')).click();
      break;
    } catch (error) {
      if (attempt === 2) throw error;
      log(`answer attempt ${attempt + 1} reset (${error.message}); retrying`);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  // 9. The teacher turn continues: review prose + session close via course_state.
  await page.waitForFunction(() => document.body.textContent.includes("isn't stable yet"), { timeout: 120000 });
  log("teacher turn continued after the save (page-anchored review prose rendered)");

  // 10. Host-side verification: the saved envelope is exactly what the editor published.
  const proof = await call("readSessionAnswers", { chatId: CHAT_ID });
  assert.equal(proof.found, true, "host session must be readable through ctx.learning");
  const envelope = proof.envelopes.find((item) => item.kind === "plugin-question");
  assert.ok(envelope, "saved plugin-question envelope missing");
  assert.equal(envelope.pluginId, "palimpsest-course");
  assert.equal(envelope.typeId, "palimpsest-check");
  assert.equal(envelope.contractVersion, 1);
  assert.deepEqual(envelope.answer, { answer: "beta", confidence: "guessing" }, "the exact answer, verbatim, no coercion");
  assert.equal(envelope.grading?.result?.matchedHypothesisId, "tiny:opens-with-beta", "grading JSON reached the saved envelope");
  log(`envelope verified: kind=plugin-question typeId=palimpsest-check answer=${JSON.stringify(envelope.answer)}`);

  // 11. Plugin-side verification: the additive event log records the whole lesson.
  const events = fs.readFileSync(path.join(data, "plugins", "palimpsest-course", "data", "events.jsonl"), "utf8")
    .trim().split("\n").map(JSON.parse);
  const types = events.map((event) => event.type);
  for (const expected of ["book.imported", "lesson.attempt", "lesson.diagnosis", "capability.gained", "lesson.session_ended"])
    assert.ok(types.includes(expected), `event log must include ${expected}`);
  const attempt = events.find((event) => event.type === "lesson.attempt");
  assert.equal(attempt.payload.confidence, "guessing");
  assert.ok(new Set(events.map((event) => event.id)).size === events.length, "event ids are unique");
  log("event log verified: import, attempt, diagnosis, capability, session end");

  // 12. Host progression state: the plugin wrote nothing into host learning files.
  const graphDir = path.join(data, "graph");
  const hostFiles = fs.existsSync(graphDir) ? fs.readdirSync(graphDir) : [];
  assert.equal(hostFiles.length, 0, "plugin must not write host graph/progression files");
  log("no host progression files written by the plugin");

  // 13. Disable: data preserved, bridge closed.
  assert.equal((await json(origin + "/api/plugins/palimpsest-course", "PUT", { enabled: false })).status, 200);
  assert.ok(fs.existsSync(path.join(data, "plugins", "palimpsest-course", "data", "events.jsonl")), "disable must not delete plugin data");
  const stopped = await json(origin + "/api/plugins/palimpsest-course/call", "POST", { operation: "courseState", input: {} });
  assert.ok(stopped.status !== 200, "disabled plugin must not accept bridge calls");
  log("disabled cleanly; plugin data preserved");

  log(`PASS — provider requests seen: ${providerRequests.length}`);
  log("loopback tool surface included: " + JSON.stringify(providerRequests.flatMap((request) => request.toolNames ?? []).filter(Boolean)));
} catch (error) {
  failed = true;
  console.error("\n[host-smoke] FAILED:", error?.message ?? error);
  if (serverLogTail) console.error("[host-smoke] host log tail:\n" + serverLogTail);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (serverProcess) {
    try { process.kill(-serverProcess.pid, "SIGTERM"); } catch { try { serverProcess.kill("SIGTERM"); } catch { /* already gone */ } }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    try { process.kill(-serverProcess.pid, "SIGKILL"); } catch { /* already gone */ }
  }
  if (provider) provider.close();
  if (!KEEP_HOME && !failed) fs.rmSync(home, { recursive: true, force: true });
  else log(`home kept at ${home}`);
}
process.exit(failed ? 1 : 0);

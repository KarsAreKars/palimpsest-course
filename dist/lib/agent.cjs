/** Plugin-owned managed course conversations. Uses only the public managed
 * agent/model-catalog APIs; records stay under the host's plugin agent store. */

const crypto = require("node:crypto");
const { readJson, writeJsonAtomic } = require("./store.cjs");
const { courseState } = require("./teach.cjs");

const OPENING_PROMPT = [
  "Begin the Palimpsest course.",
  "Your first tool call must be course_state.",
  "Then give a concise, welcoming opening plan for the current section, grounded in its returned passage and route.",
  "Cite book claims as ⟦book p.N⟧, label inference ⟦derived⟧ and outside knowledge ⟦beyond⟧.",
  "Use the exact returned anchors; never invent citations. Ask at most one opening question, not a diagnostic batch.",
].join(" ");

const MANAGED_COURSE_INSTRUCTIONS = [
  "You are the Palimpsest Course professor in a plugin-owned managed conversation.",
  "On every new course opening, your FIRST tool call is course_state; do not generate an opening before reading it.",
  "Ground the opening plan in the returned current section, passage, route, evidence, and exact anchor whitelist.",
  "Every book claim begins with ⟦book p.N⟧. Use ⟦derived⟧ for inference and ⟦beyond⟧ for outside knowledge.",
  "Be concise and warm. No quiz wall, diagnostic batch, scores, streaks, or trait language.",
  "Continue from the learner's messages, keep page citations accurate, and never claim to write native LearnHarness chats or learning records.",
].join("\n");

function object(value, message = "Expected an operation input object") {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
  return value;
}

function requestId(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("A stable requestId is required");
  return value;
}

function createCourseAgent(ctx, state) {
  let definitions = readJson(state.p.agentDefinitions, []);
  if (!Array.isArray(definitions)) definitions = [];
  const starts = new Map();

  const register = (entry) => ctx.agents.register({
    id: entry.id,
    model: entry.model,
    instructions: MANAGED_COURSE_INSTRUCTIONS,
    tools: [{
      name: "course_state",
      label: "Course state",
      description: "Read the active Palimpsest book's current section, route, passage, learner evidence, and exact citation anchor whitelist.",
      parameters: {
        type: "object",
        properties: {
          capability: { type: "string" },
          sessionEnded: { type: "boolean" },
          capabilities: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
      execute: async (_id, input, signal) => {
        if (ctx.signal?.aborted || signal?.aborted) throw new Error("Course plugin disabled or run cancelled");
        return courseState(state, input);
      },
    }],
  });

  for (const entry of definitions) {
    if (entry && typeof entry.id === "string" && entry.model) ctx.cleanup(register(entry));
  }
  definitions = definitions.filter((entry) => entry && typeof entry.id === "string" && entry.model);

  async function selectedModel(input) {
    const catalog = await ctx.inference.catalog();
    const explicit = input.model;
    if (explicit !== undefined) {
      object(explicit, "model must name a configured host model");
      if (typeof explicit.provider !== "string" || typeof explicit.id !== "string") throw new Error("Select a configured host model");
      if (explicit.thinkingLevel !== undefined && !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(explicit.thinkingLevel)) {
        throw new Error("Invalid model thinkingLevel");
      }
      if (!catalog.models.some((model) => model.provider === explicit.provider && model.id === explicit.id)) {
        throw new Error("The selected model is not available in your configured host connections");
      }
      return {
        provider: explicit.provider,
        id: explicit.id,
        ...(explicit.thinkingLevel !== undefined ? { thinkingLevel: explicit.thinkingLevel } : {}),
      };
    }
    if (!catalog.defaults?.model) return null;
    return {
      provider: catalog.defaults.model.provider,
      id: catalog.defaults.model.id,
      ...(catalog.defaults.thinkingLevel !== undefined ? { thinkingLevel: catalog.defaults.thinkingLevel } : {}),
    };
  }

  function ensureDefinition(model) {
    const id = "course_" + crypto.createHash("sha256").update(JSON.stringify(model)).digest("hex").slice(0, 24);
    const existing = definitions.find((entry) => entry.id === id);
    if (existing) return existing;
    const entry = { id, model };
    const next = [...definitions, entry];
    writeJsonAtomic(state.p.agentDefinitions, next);
    ctx.cleanup(register(entry));
    definitions = next;
    return entry;
  }

  function result(bookHash, conversation, snapshot, resumed) {
    return {
      needsModelSetup: false,
      bookHash,
      agentId: conversation.agentId,
      definitionId: conversation.definitionId,
      model: conversation.model,
      snapshot,
      resumed,
    };
  }

  async function startNow(input) {
    const bookHash = input.bookHash ?? state.currentBookHash();
    state.selectBook(bookHash);
    const id = requestId(input.requestId);
    let conversation = state.conversation(bookHash);

    if (conversation) {
      let snapshot = ctx.agents.get(conversation.agentId);
      if (!conversation.openingAccepted) {
        snapshot = await ctx.agents.send(conversation.agentId, OPENING_PROMPT, {
          requestId: conversation.startRequestId,
          purpose: "user",
        });
        conversation = state.saveConversation(bookHash, { ...conversation, openingAccepted: true });
      } else if (input.retry === true && ["error", "interrupted"].includes(snapshot.status)) {
        snapshot = await ctx.agents.run(conversation.agentId, { requestId: id, purpose: "user" });
      }
      return result(bookHash, conversation, ctx.agents.get(conversation.agentId), true);
    }

    const model = await selectedModel(input);
    if (!model) {
      return { needsModelSetup: true, bookHash, requestId: id, snapshot: null };
    }
    const definition = ensureDefinition(model);
    if (ctx.signal?.aborted) throw new Error("Course plugin disabled");
    const created = ctx.agents.create(definition.id);
    conversation = state.saveConversation(bookHash, {
      agentId: created.id,
      definitionId: definition.id,
      model,
      startRequestId: id,
      openingAccepted: false,
    });
    await ctx.agents.send(created.id, OPENING_PROMPT, { requestId: id, purpose: "user" });
    conversation = state.saveConversation(bookHash, { ...conversation, openingAccepted: true });
    return result(bookHash, conversation, ctx.agents.get(created.id), false);
  }

  async function start(value) {
    const input = object(value);
    const bookHash = input.bookHash ?? state.currentBookHash();
    // Join concurrent starts for one book, even if two windows generated
    // different request IDs. The persisted startRequestId remains canonical.
    if (starts.has(bookHash)) return starts.get(bookHash);
    const pending = startNow(input).finally(() => starts.delete(bookHash));
    starts.set(bookHash, pending);
    return pending;
  }

  function conversationFor(input) {
    const value = object(input ?? {});
    const bookHash = typeof value.bookHash === "string" ? value.bookHash : state.currentBookHash();
    const conversation = state.conversation(bookHash);
    if (!conversation) return { bookHash, agentId: null, snapshot: null };
    return {
      bookHash,
      agentId: conversation.agentId,
      definitionId: conversation.definitionId,
      model: conversation.model,
      openingAccepted: conversation.openingAccepted === true,
      snapshot: ctx.agents.get(conversation.agentId),
    };
  }

  async function send(value) {
    const input = object(value);
    const current = conversationFor(input);
    if (!current.agentId) throw new Error("Open a book before sending a course message");
    if (typeof input.text !== "string" || !input.text.trim()) throw new Error("A course message is required");
    return ctx.agents.send(current.agentId, input.text, { requestId: requestId(input.requestId), purpose: "user" });
  }

  function abort(value) {
    const current = conversationFor(object(value ?? {}));
    if (current.agentId) ctx.agents.abort(current.agentId);
    return { aborted: Boolean(current.agentId), agentId: current.agentId };
  }

  return { start, state: conversationFor, send, abort };
}

module.exports = { OPENING_PROMPT, MANAGED_COURSE_INSTRUCTIONS, createCourseAgent };

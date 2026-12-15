/** The one host-native question type (`palimpsest-check`), the one teacher
 *  tool (`course_state`), and the teacher instruction contract.
 *  LearnHarness owns progression, the pose, and the saved answer envelope;
 *  the plugin supplies schemas, sync grading (diagnosis), evidence, and the
 *  page anchor whitelist. */

const { anchorInWhitelist, anchorWhitelist, passage } = require("./book.cjs");
const { diagnose } = require("./diagnose.cjs");
const { firstUnfinished, buildRoute, skipRecommendation, conceptSlugFor } = require("./route.cjs");

const QUESTION_TYPE_ID = "palimpsest-check";
const TEACH_TOOL_NAME = "palimpsest_check";
const CONTRACT_VERSION = 1;

/** TypeBox-compatible plain JSON Schema for the question payload. */
const QUESTION_SCHEMA = {
  type: "object",
  properties: {
    conceptSlug: { type: "string", minLength: 3, pattern: "\\S", description: "Normalized concept slug for this check." },
    sectionId: { type: "string", description: "Route section id from course_state. Advisory metadata; the anchor whitelist, not this label, gates citation validity." },
    checkKind: {
      type: "string",
      enum: ["recognition", "transfer"],
      default: "recognition",
      description: "Recognition elicits the current model; transfer is a fresh application after repair. Defaults to recognition for legacy payloads.",
    },
    support: {
      type: "string",
      enum: ["unaided"],
      default: "unaided",
      description: "The learner completed the check without agent assistance. Defaults to unaided for legacy payloads.",
    },
    anchor: {
      type: "object",
      description: "A whitelisted page anchor from the book manifest alignment.",
      properties: {
        page: { type: "integer", minimum: 1 },
        md_char_start: { type: "integer", minimum: 0 },
        md_char_end: { type: "integer", minimum: 0 },
      },
      required: ["page", "md_char_start", "md_char_end"],
      additionalProperties: false,
    },
    prompt: { type: "string", description: "Optional legacy duplicate; put the full learner question in the tool's top-level question field instead." },
  },
  required: ["conceptSlug", "anchor"],
  additionalProperties: false,
};

/** Confidence lives inside the plugin answer payload: the host's native
 *  confidence field is quiz-only, and plugin answers are opaque JSON. */
const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    answer: { type: "string", description: "The learner's answer in their own words." },
    confidence: { type: "string", enum: ["sure", "think-so", "guessing"], description: "One tap before answering." },
  },
  required: ["answer", "confidence"],
  additionalProperties: false,
};

/** Teacher instruction contract: the professor behavior, additive to the host
 *  prompt. Identity-safe process language; provenance labels on every claim;
 *  no quiz wall, no scores, no re-drilling of settled concepts. */
const TEACHER_INSTRUCTIONS = [
  "Palimpsest Course plugin is active for this conversation. Behaviors:",
  "1. When the learner asks to start or continue the Palimpsest course, your FIRST tool call is course_state. Do not call list_sessions, list_propositions, read, find, ls, pdf, or ask_user_question first. Open at the current section it names. No quiz wall, no assessment phase, no diagnostic batch.",
  "2. Immediately after course_state, give a short book-grounded opening at the current section and at most one recognition beat using palimpsest_check with checkKind:'recognition', support:'unaided', and a whitelisted anchor. Elicit the learner's current model in their own words; do not begin with a batch of tests. Use the section's COMPLETE sectionId verbatim from course_state and a descriptive conceptSlug of at least 3 characters; never use one-letter placeholders such as T or m. Put the full learner-facing question in the top-level question field. Do not inspect the PDF or filesystem: course_state already supplies the passage and exact valid anchors. Copy one anchor object exactly; never invent or alter its offsets. Never substitute ask_user_question for palimpsest_check. If the host's global style is explanation-first, pose the check after the explanation.",
  "3. Every claim you make begins with one provenance label: ⟦book p.N⟧ for a passage at a whitelisted anchor, ⟦derived⟧ for your inference, ⟦beyond⟧ for world knowledge outside the book. Never present unanchored text as book content, and never invent a citation.",
  "4. Meno Recognition Loop: elicit the current model, challenge that model with the cited page evidence, then help the learner repair it in their own words. If matchedHypothesisId is named, name the wrong reading (the idea, never the person) and cite the counterexample passage at its anchor page. Use process language only: \"this concept isn't stable yet\", never trait language, scores, or comparison. A high-confidence error is valuable evidence. Offer one consequence-free recognition retry when useful.",
  "5. If the grading result has matchedHypothesisId null (fallback), give one small cue (one-corner rule); if it does not unlock a productive next step, change approach rather than repeat louder.",
  "6. Only after repair, pose at most one fresh unaided transfer application using checkKind:'transfer' and support:'unaided'. It must require use in a new example, not recitation, paraphrase, or repetition of the repaired answer. Do not provide the answer, complete the application for the learner, or stack further transfer checks.",
  "7. Recognition answers, recitation, assisted repair, retries, and agent-completed work are diagnostic evidence, never capability. Record a capability only from the learner's own successful fresh unaided transfer. Do not re-drill a settled concept; the host scheduler owns later review. Sessions end cleanly: report capabilities gained, remaining uncertainties, and the updated route, never a scorecard.",
  "8. When the learner independently succeeds at that transfer, call course_state with {capability: \"<what they can now do>\"} so the course ledger records it. If there is only recognition or assisted evidence, leave the capability unrecorded and name the remaining uncertainty.",
].join("\n");

/** Register the palimpsest-check question type. `state` supplies plugin
 *  storage access (see backend.cjs). */
function registerCheckType(ctx, state) {
  return ctx.registerQuestionType({
    id: QUESTION_TYPE_ID,
    label: "Palimpsest check",
    contractVersion: CONTRACT_VERSION,
    showThinking: false,
    questionSchema: QUESTION_SCHEMA,
    answerSchema: ANSWER_SCHEMA,
    teach: {
      toolName: TEACH_TOOL_NAME,
      description: "Pose one page-anchored Meno-loop check. Put the FULL learner-facing question in the top-level question field. Payload: {conceptSlug, sectionId (FULL verbatim route id from course_state, at least 3 characters; never a one-letter placeholder), anchor (copy exactly from course_state), checkKind?: 'recognition'|'transfer', support?: 'unaided'}. Omitted checkKind/support default to recognition/unaided. Use recognition to elicit the current model; use transfer only once after repair for a fresh application. The learner answers in their own words with one confidence tap: sure, think-so, or guessing.",
    },
    probe: {
      toolName: TEACH_TOOL_NAME,
      description: "Begin or continue the Palimpsest course with one page-anchored recognition check, not a generic diagnostic quiz. Put the FULL learner-facing question in the top-level question field. Payload: {conceptSlug, sectionId (FULL verbatim route id from course_state, at least 3 characters; never a one-letter placeholder), anchor (copy exactly from course_state), checkKind?: 'recognition'|'transfer', support?: 'unaided'}. Omitted checkKind/support default to recognition/unaided. After repair, use at most one fresh unaided transfer application. The learner answers in their own words with one confidence tap: sure, think-so, or guessing.",
    },
    validateQuestion(context) {
      const payload = context?.input?.payload ?? context?.input;
      if (!payload || typeof payload !== "object") return ["payload is required"];
      if (typeof context?.input?.question !== "string" || !context.input.question.trim()) return ["question is required"];
      const book = state.currentBook();
      if (!book) return ["no book is imported in this course plugin"];
      if (payload.checkKind !== undefined && !["recognition", "transfer"].includes(payload.checkKind)) {
        return ["checkKind must be recognition | transfer"];
      }
      if (payload.support !== undefined && payload.support !== "unaided") {
        return ["support must be unaided"];
      }
      if (!anchorInWhitelist(book, payload.anchor)) return ["anchor is not in the book manifest whitelist"];
      return undefined;
    },
    validateAnswer(context) {
      const answer = context?.answer;
      if (!answer || typeof answer.answer !== "string" || !answer.answer.trim()) return ["answer is empty"];
      if (!["sure", "think-so", "guessing"].includes(answer.confidence)) return ["confidence must be sure | think-so | guessing"];
      return undefined;
    },
    gradeAnswer(context) {
      const book = state.currentBook();
      const ledger = state.ledger();
      const payload = context?.input?.payload ?? context?.input ?? {};
      const grading = diagnose(ledger, payload, context?.answer);
      // Record the attempt in the additive event stream. A grading failure
      // must not lose the learner's answer: diagnose is pure and guarded.
      try {
        state.recordAttempt({
          bookHash: state.currentBookHash(),
          conceptSlug: grading.conceptSlug ?? payload.conceptSlug,
          sectionId: payload.sectionId,
          answer: context?.answer?.answer,
          confidence: grading.confidence,
          checkKind: grading.checkKind,
          support: grading.support,
          matchedHypothesisId: grading.matchedHypothesisId,
          highConfidenceError: grading.highConfidenceError,
          correct: grading.matchedHypothesisId ? false : null,
        });
      } catch { /* the saved envelope still carries grading; the event is audit-only */ }
      if (grading.matchedHypothesisId) {
        try {
          state.recordDiagnosis?.({
            bookHash: state.currentBookHash(),
            conceptSlug: grading.conceptSlug ?? payload.conceptSlug,
            checkKind: grading.checkKind,
            support: grading.support,
            matchedHypothesisId: grading.matchedHypothesisId,
            anchor: grading.anchor,
          });
        } catch { /* audit-only */ }
      }
      if (book && grading.anchor) {
        const cited = passage(book, grading.anchor);
        if (cited) grading.passage = cited.text.slice(0, 400);
      }
      return grading;
    },
  });
}

/** Shared grounding for native teacher tools and plugin-owned managed agents.
 *  Both surfaces deliberately execute this exact function so their passage,
 *  route, evidence, and citation whitelist cannot drift apart. */
async function courseState(state, input = {}) {
  const book = state.currentBook();
  if (!book) {
    return { content: [{ type: "text", text: "No hpub book is imported yet. Ask the learner to open the Palimpsest Course view and import a book." }], details: { imported: false } };
  }
  const ledger = state.ledger();
  const current = firstUnfinished(book, ledger);
  const currentSection = current
    ? book.sections.find((s) => s.id === current.sectionId)
    : null;
  if (typeof input?.capability === "string" && input.capability.trim()) {
    state.recordCapability({
      bookHash: state.currentBookHash(),
      conceptSlug: currentSection ? conceptSlugFor(currentSection) : "course",
      statement: input.capability.trim(),
    });
  }
  if (input?.sessionEnded === true) {
    const named = Array.isArray(input.capabilities) ? input.capabilities.filter((c) => typeof c === "string" && c.trim()) : [];
    for (const statement of named) {
      state.recordCapability({
        bookHash: state.currentBookHash(),
        conceptSlug: currentSection ? conceptSlugFor(currentSection) : "course",
        statement: statement.trim(),
      });
    }
    state.recordSessionEnd({
      bookHash: state.currentBookHash(),
      capabilities: named,
    });
  }
  const route = buildRoute(book, state.ledger());
  const freshLedger = state.ledger();
  const activeBookHash = state.currentBookHash();
  const recentChecks = freshLedger.attempts
    .filter((attempt) =>
      attempt.bookHash === activeBookHash &&
      (!currentSection || attempt.sectionId === currentSection.id)
    )
    .slice(-6)
    .reverse()
    .map((attempt) => ({
      conceptSlug: attempt.conceptSlug,
      sectionId: attempt.sectionId,
      checkKind: attempt.checkKind,
      support: attempt.support,
      answer: attempt.answer,
      confidence: attempt.confidence,
      matchedHypothesisId: attempt.matchedHypothesisId,
      highConfidenceError: attempt.highConfidenceError,
      correct: attempt.correct,
      at: attempt.at,
    }));
  const detail = {
    imported: true,
    bookHash: activeBookHash,
    title: book.title,
    section: currentSection ? {
      id: currentSection.id,
      heading: currentSection.heading,
      mdSpan: { start: currentSection.md_char_start, end: currentSection.md_char_end },
      pages: currentSection.pages,
      passage: currentSection.body.slice(0, 600),
    } : null,
    route: route.map((row) => ({ sectionId: row.sectionId, heading: row.heading, status: row.status })),
    evidence: {
      hypotheses: state.hypothesesForCurrentSection(),
      capabilities: freshLedger.capabilities.map((c) => ({ statement: c.statement, conceptSlug: c.conceptSlug })),
      recentChecks,
      skipNote: skipRecommendation(book, freshLedger),
    },
    anchorWhitelist: anchorWhitelist(book),
  };
  const sectionAnchors = currentSection
    ? detail.anchorWhitelist.filter((anchor) =>
        anchor.md_char_start < currentSection.md_char_end &&
        anchor.md_char_end > currentSection.md_char_start
      ).slice(0, 16)
    : [];
  detail.sectionAnchors = sectionAnchors;
  const text = currentSection
    ? `⟦book p.${currentSection.pages.join(",")}⟧ Current section: "${currentSection.heading}". ` +
      `Route: ${route.filter((r) => r.status === "unfinished").length} unfinished section(s).\n` +
      `Opening passage:\n${currentSection.body.slice(0, 2400)}\n\n` +
      `Valid anchors for palimpsest_check (copy one exactly; do not alter offsets):\n${JSON.stringify(sectionAnchors)}`
    : `Course "${book.title}" has no unfinished sections.`;
  return { content: [{ type: "text", text }], details: detail };
}

/** Register the single read-mostly teacher tool: course state, current
 *  section, citation whitelist; optionally record a capability. */
function registerCourseTools(ctx, state) {
  return ctx.registerTools({
    agents: ["prober", "teacher", "practice"],
    create(_agentContext) {
      return [{
        name: "course_state",
        label: "Course state",
        description: "Read the Palimpsest course state for this teaching turn: the imported book, the current section with its passage and pages, the learner's evidence (misconception hypotheses, capabilities, recent recognition/transfer checks, route note), and the anchor whitelist for citations. Recent checks are evidence only; LearnHarness owns progression. Optional {capability} records what the learner can now do only after successful fresh unaided transfer, never recitation or agent-completed work.",
        parameters: {
          type: "object",
          properties: {
            capability: { type: "string", description: "After the learner independently succeeds at a fresh unaided transfer, state what they can now do; recorded in the course ledger. Never record recognition, recitation, assisted repair, or agent-completed work as capability." },
            sessionEnded: { type: "boolean", description: "Set true on the closing turn: records lesson.session_ended with the capabilities named this session." },
            capabilities: { type: "array", items: { type: "string" }, description: "Capabilities established by the learner's own successful fresh unaided transfer this session; exclude recognition, recitation, assisted repair, and agent-completed work." },
          },
          additionalProperties: false,
        },
        execute: async (_id, input) => courseState(state, input),
      }];
    },
  });
}

function registerInstructions(ctx) {
  return ctx.registerInstructions({ agents: ["prober", "teacher", "practice"], text: TEACHER_INSTRUCTIONS });
}

module.exports = {
  QUESTION_TYPE_ID, TEACH_TOOL_NAME, CONTRACT_VERSION,
  QUESTION_SCHEMA, ANSWER_SCHEMA, TEACHER_INSTRUCTIONS,
  courseState, registerCheckType, registerCourseTools, registerInstructions,
};

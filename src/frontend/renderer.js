/** Renderer for the palimpsest-check question type.
 *  The editor is controlled by the host: it publishes
 *  {status:"empty"|"unready"|"ready", value:{answer, confidence}} via onChange;
 *  the host latches, validates, grades, and saves the envelope. The plugin
 *  never submits on its own. */

import { sourceLink } from "./deeplink.js";

const CONFIDENCE = [
  { id: "sure", label: "Sure" },
  { id: "think-so", label: "Think so" },
  { id: "guessing", label: "Guessing" },
];

export function registerCheckRenderer(ctx) {
  return ctx.registerQuestionRenderer({
    id: "palimpsest-check",
    supportedContractVersions: [1],

    mountQuestion(container, context) {
      const payload = context?.input?.payload ?? {};
      const root = el("div", "pc-question");
      const prompt = el("p", "pc-prompt", typeof payload.prompt === "string" ? payload.prompt : "");
      root.append(prompt);
      if (payload.anchor && Number.isInteger(payload.anchor.page)) {
        const chip = el("span", "pc-page-chip", `⟦book p.${payload.anchor.page}⟧`);
        root.append(chip);
      }
      container.append(root);
      return () => root.remove();
    },

    mountAnswerEditor(container, context) {
      let confidence = null;
      const root = el("div", "pc-editor");
      const textarea = el("textarea", "pc-answer-input");
      textarea.rows = 3;
      textarea.placeholder = "Answer in your own words…";
      textarea.setAttribute("aria-label", "Your answer");
      const confidenceRow = el("div", "pc-confidence");
      const confidenceLabel = el("span", "pc-confidence-label", "How sure are you?");
      confidenceRow.append(confidenceLabel);
      const buttons = new Map();
      for (const option of CONFIDENCE) {
        const button = el("button", "pc-confidence-button", option.label);
        button.type = "button";
        button.setAttribute("aria-pressed", "false");
        button.addEventListener("click", () => {
          confidence = option.id;
          for (const [id, node] of buttons) node.setAttribute("aria-pressed", String(id === confidence));
          publish();
        });
        buttons.set(option.id, button);
        confidenceRow.append(button);
      }
      const statusLine = el("p", "pc-editor-status");
      root.append(textarea, confidenceRow, statusLine);
      container.append(root);

      const state = () => {
        const answer = textarea.value.trim();
        if (!answer) return { status: "empty" };
        if (!confidence) return { status: "unready", value: { answer, confidence: null } };
        return { status: "ready", value: { answer, confidence } };
      };
      const publish = () => {
        const next = state();
        // The host's controlled-answer wrapper requires a value for every
        // non-empty state — a bare {status:"unready"} fails the generation.
        context.onChange(next.status === "empty" ? { status: "empty" } : next);
        statusLine.textContent = next.status === "ready" ? "" : next.status === "unready" ? "Pick how sure you are — one tap." : "";
      };
      textarea.addEventListener("input", publish);

      // Seed from a controlled restore value (host re-mount/retry paths).
      const seed = (answerState) => {
        if (answerState && answerState.status !== "empty" && answerState.value && typeof answerState.value.answer === "string") {
          textarea.value = answerState.value.answer;
          confidence = answerState.value.confidence ?? null;
          for (const [id, node] of buttons) node.setAttribute("aria-pressed", String(id === confidence));
        }
      };
      seed(context.answer);

      return {
        update({ answer, active }) {
          if (answer) seed(answer);
          textarea.disabled = active === false;
        },
        focus() { textarea.focus(); },
        dispose() { root.remove(); },
      };
    },

    async mountAnswered(container, context) {
      const payload = context?.input?.payload ?? {};
      const answer = context?.answer ?? {};
      const grading = context?.grading;
      const root = el("div", "pc-answered");
      const answerText = typeof answer.answer === "string" ? answer.answer : JSON.stringify(answer);
      root.append(el("p", "pc-answered-answer", answerText));
      const confidence = el("span", "pc-page-chip", `confidence: ${answer.confidence ?? "unspecified"}`);
      root.append(confidence);
      const badgeContainer = el("span", "pc-badge-slot");
      root.append(badgeContainer);
      let outcome = "Recorded — the teacher continues from your answer.";
      if (grading && "result" in grading && grading.result && typeof grading.result === "object") {
        const result = grading.result;
        outcome = result.matchedHypothesisId
          ? `A known wrong reading was detected (hypothesis ${result.matchedHypothesisId}); the teacher names it with page evidence.`
          : "No seeded misconception matched; the teacher gives one small cue.";
        if (result.highConfidenceError) outcome += " A high-confidence error is especially useful evidence.";
      } else if (grading && "error" in grading) {
        outcome = "Grading fell back; the teacher continues with a hint.";
      }
      root.append(el("p", "pc-outcome", outcome));
      if (ctx.ui?.mountBadge) {
        ctx.ui.mountBadge(badgeContainer, { text: "⟦book⟧ page-anchored check" }, { signal: context.signal });
      }
      if (payload.anchor && Number.isInteger(payload.anchor.page)) {
        try {
          const state = await ctx.call("courseState");
          if (state?.imported && state.bookHash) {
            const link = el("a", "pc-source-link", `Open page ${payload.anchor.page} in Palimpsest Reader`);
            link.href = sourceLink(state.bookHash, payload.anchor);
            link.rel = "noopener noreferrer";
            root.append(link);
          }
        } catch { /* the answered card still renders without the link */ }
      }
      container.append(root);
      return () => root.remove();
    },
  });
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

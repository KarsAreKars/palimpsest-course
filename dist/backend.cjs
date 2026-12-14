/** Palimpsest Course — backend entrypoint (Node CommonJS).
 *  Wires storage state, the frontend call bridge, the host-native question
 *  type, the teacher tool, and the teacher instructions. No top-level side
 *  effects; everything happens inside activate(ctx). */

const { createState, registerHandlers } = require("./lib/handlers.cjs");
const { createCourseAgent } = require("./lib/agent.cjs");
const { registerCheckType, registerCourseTools, registerInstructions } = require("./lib/teach.cjs");

function activate(ctx) {
  const state = createState(ctx);
  const courseAgent = createCourseAgent(ctx, state);
  const cleanups = [
    registerHandlers(ctx, state, courseAgent),
    registerCheckType(ctx, state),
    registerCourseTools(ctx, state),
    registerInstructions(ctx),
  ];
  const cleanup = () => {
    for (const fn of cleanups.splice(0).reverse()) {
      try { fn(); } catch { /* best-effort deactivation */ }
    }
  };
  ctx.cleanup(cleanup);
  return cleanup;
}

module.exports = { activate };

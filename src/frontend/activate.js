/** Palimpsest Course — frontend entrypoint (browser ES module).
 *  Registers the full-screen course view, its navigation chrome, the plugin
 *  settings page, and the palimpsest-check question renderer.
 *
 *  BUILD NOTE: the host serves the frontend entry at
 *  /api/plugins/<id>/assets/main.js and only allowlists assets/* below it,
 *  so relative imports would double-prefix. Like the host's own plugins the
 *  shipped frontend is ONE module; scripts/build.mjs assembles it from the
 *  sources in src/frontend/. This file is the activate() source. */

export function activate(ctx) {
  const cleanups = [];

  ctx.registerView({
    id: "course",
    name: "Palimpsest Course",
    mount(container, signal) {
      return mountCourseView(ctx, container, signal);
    },
  });

  ctx.registerAction({
    id: "open",
    name: "Open Palimpsest Course",
    run: () => ctx.app.openView("course"),
  });
  // Registration alone creates no navigation chrome; place the action.
  ctx.placeAction({ id: "sidebar-open", actionId: "open", location: "sidebar" });
  ctx.placeAction({ id: "graph-open", actionId: "open", location: "graph" });
  ctx.placeAction({ id: "session-open", actionId: "open", location: "top-bar", sessions: ["teaching", "practice"] });

  // Exactly one Settings page; only book/local toggles — teaching style,
  // model/provider, and progression belong to LearnHarness, never here.
  const settings = ctx.registerSettings({
    rows: [
      {
        key: "palimpsestFolder",
        type: "text",
        label: "Palimpsest books folder",
        description: "Folder scanned for .hpub books (your Palimpsest library's book folder). Leave empty to disable discovery.",
        value: "",
        onChange: async (value) => {
          settings.rows.find((row) => row.key === "palimpsestFolder").value = value;
          await ctx.call("setSettings", { palimpsestFolder: value });
        },
        validate: (value) => (typeof value === "string" ? undefined : "Folder path must be text"),
      },
      {
        key: "telemetry",
        type: "toggle",
        label: "Local reading telemetry",
        description: "Let dwell/rereading signals suggest probes. Off by default; never a grade.",
        value: false,
        onChange: async (value) => {
          settings.rows.find((row) => row.key === "telemetry").value = value;
          await ctx.call("setSettings", { telemetry: value });
        },
      },
      {
        key: "experiments",
        type: "toggle",
        label: "Experimental beats",
        description: "Spatial-anchor reviews and similar experiments. Off by default.",
        value: false,
        onChange: async (value) => {
          settings.rows.find((row) => row.key === "experiments").value = value;
          await ctx.call("setSettings", { experiments: value });
        },
      },
    ],
  });
  cleanups.push(typeof settings === "function" ? settings : () => settings.dispose?.());

  cleanups.push(registerCheckRenderer(ctx));

  return () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      try { cleanup(); } catch { /* best-effort deactivation */ }
    }
  };
}

// Re-exported so the deep-link builder stays unit-testable from the built
// artifact (the bundle keeps these names in scope).
export { sourceLink, pageCfiPlaceholder } from "./deeplink.js";

/** The full-screen Palimpsest Course view: import or discover one hpub, see
 *  the TOC-ordered route, continue at the first unfinished section, and open
 *  the source page in Palimpsest Reader. No diagnostic wall, no settings
 *  ceremony — open a book and begin. */

import { sourceLink } from "./deeplink.js";

export function mountCourseView(ctx, container, signal) {
  const root = element("div", "pc-view");
  container.append(root);
  let disposers = [];

  const clear = () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose.dispose ? dispose.dispose() : dispose(); } catch { /* best-effort */ }
    }
    root.replaceChildren();
  };
  const dispose = () => {
    clear();
    root.remove();
  };
  signal.addEventListener("abort", dispose, { once: true });

  async function refresh() {
    if (signal.aborted) return;
    clear();
    let state = null;
    try { state = await ctx.call("courseState"); } catch { /* bridge unavailable */ }
    if (!state?.imported) mountImport(root);
    else mountCourse(root, state);
  }

  function mountImport(parent) {
    const intro = element("div", "pc-panel");
    const heading = element("h2", "pc-heading", "Open a book, begin the course");
    const copy = element("p", "pc-copy", "Choose an .hpub book exported from Palimpsest, or discover one from your Palimpsest library folder. The first lesson opens at the first unfinished section — no setup, no quiz.");
    intro.append(heading, copy);

    const row = element("div", "pc-import-row");
    const fileInput = element("input", "pc-file-input");
    fileInput.type = "file";
    fileInput.setAttribute("accept", ".hpub");
    fileInput.setAttribute("aria-label", "Choose an .hpub book");
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      setStatus(`Importing ${file.name}…`);
      try {
        const bytes = await file.arrayBuffer();
        let binary = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.byteLength; i += chunk) {
          binary += String.fromCharCode(...new Uint8Array(bytes, i, Math.min(chunk, bytes.byteLength - i)));
        }
        const imported = await ctx.call("importHpub", { name: file.name, dataBase64: btoa(binary) });
        setStatus(`Imported “${imported.title}” — ${imported.sectionCount} sections.`);
        await refresh();
      } catch (error) {
        setStatus(`Could not import: ${error?.message ?? error}`, true);
      }
    });
    const discoverButton = element("button", "pc-button", "Discover Palimpsest books");
    discoverButton.type = "button";
    discoverButton.addEventListener("click", async () => {
      setStatus("Scanning your Palimpsest books folder…");
      try {
        const result = await ctx.call("discoverPalimpsest");
        if (result?.found) {
          setStatus(`Discovered and imported “${result.imported.title}”.`);
          await refresh();
        } else {
          setStatus(`No new book imported: ${result?.reason ?? "nothing found"}`, true);
        }
      } catch (error) {
        setStatus(`Discovery failed: ${error?.message ?? error}`, true);
      }
    });
    row.append(fileInput, discoverButton);
    const status = element("p", "pc-status");
    intro.append(row, status);
    parent.append(intro);

    function setStatus(text, isError = false) {
      status.textContent = text;
      status.classList.toggle("pc-error", isError);
    }
  }

  function mountCourse(parent, state) {
    const header = element("div", "pc-course-header");
    header.append(
      element("h2", "pc-heading", state.title),
      element("p", "pc-copy", "The book's own order is the course. Skips are recommendations you can undo; LearnHarness decides advancement."),
    );
    const actions = element("div", "pc-import-row");
    const discoverButton = element("button", "pc-button", "Discover more books");
    discoverButton.type = "button";
    discoverButton.addEventListener("click", async () => {
      try {
        const result = await ctx.call("discoverPalimpsest");
        if (result?.found) await refresh();
      } catch { /* discovery is an accelerator, never a blocker */ }
    });
    actions.append(discoverButton);
    header.append(actions);
    parent.append(header);

    if (state.current) {
      const current = state.route.find((row) => row.sectionId === state.current.sectionId);
      const panel = element("div", "pc-panel pc-current");
      panel.append(element("h3", "pc-subheading", `Current section — ${state.current.heading}`));
      if (current?.pages?.length) {
        const link = element("a", "pc-source-link", `Open page ${current.pages[0]} in Palimpsest Reader`);
        link.href = sourceLink(state.bookHash, current.pages[0]);
        link.rel = "noopener noreferrer";
        panel.append(link);
      }
      const excerptSlot = element("div", "pc-excerpt");
      panel.append(excerptSlot);
      parent.append(panel);
      const section = state.current;
      ctx.ui?.mountMarkdown?.(excerptSlot, { text: `*Pages ${(current?.pages ?? []).join(", ")} · begins at character ${section.md_char_start}*` }, { signal });
      const begin = element("p", "pc-copy", "Start (or continue) a teaching session in LearnHarness — the professor opens here and asks the first check in flow, with sure / think-so / guessing confidence.");
      panel.append(begin);
    }

    const routeSlot = element("div", "pc-route");
    parent.append(routeSlot);
    if (ctx.ui?.mountTree) {
      const rows = state.route.map((row) => ({
        key: `section-${row.sectionId}`,
        content: row.heading,
        cells: {
          status: row.status === "skipped" ? `skipped${row.skip?.reason ? ` — ${row.skip.reason}` : ""}` : row.status,
          pages: row.pages.length ? `p. ${row.pages.join(", ")}` : "—",
          ...(row.status === "skipped" && row.skip ? { undo: undoButton(row.skip.skipId) } : {}),
        },
      }));
      const handle = ctx.ui.mountTree(routeSlot, {
        label: `Course route for ${state.title}`,
        rows,
        columns: [
          { key: "status", header: "Status", width: "18em" },
          { key: "pages", header: "Pages", width: "8em" },
          { key: "undo", header: "", width: "7em" },
        ],
      }, { signal });
      disposers.push(handle);
    }

    function undoButton(skipId) {
      return (slot, rowSignal) => {
        const button = element("button", "pc-button pc-undo", "Undo skip");
        button.type = "button";
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            await ctx.call("undoSkip", { skipId });
            await refresh();
          } catch {
            button.disabled = false;
          }
        }, { signal: rowSignal });
        slot.append(button);
      };
    }
  }

  refresh();
  return dispose;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

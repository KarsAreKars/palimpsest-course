/** One deliberate flow: choose an hpub, import it, and open a native
 *  Teaching chat. Older hosts without createSession retain the managed-
 *  conversation fallback; neither path is a second course conversation UI. */

import { sourceLink } from "./deeplink.js";

export function mountCourseView(ctx, container, signal) {
  const root = element("div", "pc-view");
  container.append(root);
  let widgets = [];
  let course = null;
  let agent = null;
  let settings = { palimpsestFolder: "" };
  let libraryBooks = [];
  let draft = "";
  let sending = false;
  let starting = false;
  let selectedModel;
  let lastFile = null;
  let composer = null;
  let transcript = null;
  let messageWidgets = [];
  let conversationStatus = null;
  let retryConversation = null;
  let generation = 0;
  const startRequests = new Map();

  const clear = () => {
    generation += 1;
    for (const widget of messageWidgets.splice(0)) {
      try { widget.dispose(); } catch { /* best-effort */ }
    }
    for (const dispose of widgets.splice(0)) {
      try { dispose.dispose ? dispose.dispose() : dispose(); } catch { /* best-effort */ }
    }
    composer = null;
    transcript = null;
    conversationStatus = null;
    retryConversation = null;
    root.replaceChildren();
  };
  const dispose = () => {
    clear();
    offNotification();
    offResync();
    root.remove();
  };
  signal.addEventListener("abort", dispose, { once: true });

  function newRequestId() {
    return globalThis.crypto?.randomUUID?.() ?? `course-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
  function startRequest(bookHash) {
    if (!startRequests.has(bookHash)) startRequests.set(bookHash, newRequestId());
    return startRequests.get(bookHash);
  }
  function alive(token) {
    return !signal.aborted && token === generation;
  }

  async function bootstrap() {
    const token = ++generation;
    root.replaceChildren(element("p", "pc-status", "Loading your course…"));
    try {
      const [nextCourse, nextSettings, library] = await Promise.all([
        ctx.call("courseState"),
        ctx.call("getSettings").catch(() => ({ palimpsestFolder: "" })),
        ctx.call("listBooks"),
      ]);
      if (!alive(token)) return;
      course = nextCourse;
      settings = { ...settings, ...nextSettings };
      libraryBooks = library?.books ?? [];
      // Opening the plugin always shows the library. A native chat is created
      // only by an explicit Start/Resume action or a new import, never merely
      // because the plugin view was opened.
      mountChoose();
      return;
    } catch (error) {
      if (alive(token)) mountError(error, () => bootstrap(), Boolean(course?.imported));
    }
  }

  function mountChoose() {
    clear();
    agent = null;
    const panel = element("section", "pc-panel pc-welcome");
    panel.append(
      element("p", "pc-eyebrow", "PALIMPSEST COURSE"),
      element("h2", "pc-heading", "Course library"),
      element("p", "pc-copy", "Start a book at its current section, or resume the conversation you already have."),
    );
    const row = element("div", "pc-import-row");
    const chooseLabel = element("label", "pc-button pc-primary", "Choose a Palimpsest book (.hpub)");
    const fileInput = element("input", "pc-file-input");
    fileInput.type = "file";
    fileInput.setAttribute("accept", ".hpub");
    fileInput.setAttribute("aria-label", "Choose a Palimpsest book (.hpub)");
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (file) void importFile(file);
    });
    chooseLabel.append(fileInput);
    row.append(chooseLabel);
    if (settings.palimpsestFolder) {
      const discover = element("button", "pc-button pc-quiet", "Discover from configured folder");
      discover.type = "button";
      discover.addEventListener("click", () => void discoverBook(discover));
      row.append(discover);
    }
    panel.append(row);
    if (libraryBooks.length) {
      const list = element("div", "pc-book-list");
      for (const book of libraryBooks) {
        const card = element("article", "pc-book-row");
        const info = element("div", "pc-book-info");
        info.append(
          element("h3", "pc-book-title", book.title),
          element("p", "pc-book-meta", book.current?.heading ?? "Course route complete"),
        );
        const start = element("button", "pc-button pc-primary", book.nativeSessionId ? "Resume course" : "Start course");
        start.type = "button";
        start.addEventListener("click", async () => {
          start.disabled = true;
          start.textContent = book.nativeSessionId ? "Resuming…" : "Starting…";
          try {
            course = await ctx.call("selectBook", { bookHash: book.bookHash });
            await startCourse(book.bookHash, false);
          } catch (error) {
            mountError(error, () => mountChoose(), true);
          }
        });
        card.append(info, start);
        list.append(card);
      }
      panel.append(list);
    } else {
      panel.append(element("p", "pc-empty-library", "No books yet. Import an hpub to begin."));
    }
    root.append(panel);
  }

  function mountProgress(title, detail) {
    clear();
    const panel = element("section", "pc-panel pc-progress", undefined);
    panel.setAttribute("aria-live", "polite");
    panel.append(element("h2", "pc-heading", title), element("p", "pc-copy", detail));
    root.append(panel);
  }

  async function importFile(file) {
    lastFile = file;
    mountProgress("Importing your book…", `${file.name} stays in this plugin’s local data.`);
    const token = generation;
    try {
      const imported = await ctx.call("importHpub", { name: file.name, dataBase64: await fileToBase64(file) });
      if (!alive(token)) return;
      course = await ctx.call("courseState");
      await startCourse(imported.bookHash, false);
    } catch (error) {
      if (alive(token)) mountError(error, () => importFile(lastFile), false);
    }
  }

  async function discoverBook(button) {
    button.disabled = true;
    mountProgress("Looking for a new book…", "Scanning only your configured Palimpsest books folder.");
    const token = generation;
    try {
      const found = await ctx.call("discoverPalimpsest");
      if (!alive(token)) return;
      if (!found?.found) {
        mountError(new Error(found?.reason ?? "No new book found"), () => mountChoose(), false, "Back to book choice");
        return;
      }
      course = await ctx.call("courseState");
      await startCourse(found.imported.bookHash, false);
    } catch (error) {
      if (alive(token)) mountError(error, () => mountChoose(), false);
    }
  }

  async function startCourse(bookHash, retry) {
    if (starting || signal.aborted) return;
    starting = true;
    selectedModel = retry ? selectedModel : undefined;
    const nativeTeaching = typeof ctx.app?.createSession === "function";
    mountProgress(
      nativeTeaching ? "Opening your Teaching chat…" : retry ? "Opening the conversation…" : "Preparing your course…",
      nativeTeaching
        ? "Starting this book with LearnHarness’s native teacher."
        : retry ? "Resuming the existing conversation without importing again." : "Finding the current section and its page-grounded opening.",
    );
    const token = generation;
    try {
      if (nativeTeaching) {
        const title = course?.title ?? "Palimpsest Course";
        const existing = await ctx.call("nativeSessionState", { bookHash });
        if (!alive(token)) return;
        if (existing?.sessionId) {
          await ctx.app.openSession(existing.sessionId);
          if (!alive(token)) return;
          mountNativeLaunch(existing.sessionId, title);
          return;
        }
        const created = await ctx.app.createSession({
          kind: "teach",
          title,
          input: `Start my Palimpsest course on ${title}.`,
        });
        if (!created || typeof created.id !== "string" || !created.id) {
          throw new Error("LearnHarness did not return a Teaching chat id");
        }
        if (!alive(token)) return;
        await ctx.call("registerNativeSession", { bookHash, sessionId: created.id, title });
        if (!alive(token)) return;
        await ctx.app.openSession(created.id);
        if (!alive(token)) return;
        mountNativeLaunch(created.id, title);
        return;
      }
      const result = await ctx.call("startCourse", {
        bookHash,
        requestId: startRequest(bookHash),
        retry,
        ...(selectedModel ? { model: selectedModel } : {}),
      });
      if (!alive(token)) return;
      if (result?.needsModelSetup) {
        mountModelSetup(bookHash);
        return;
      }
      agent = result;
      course = await ctx.call("courseState");
      if (!alive(token)) return;
      mountConversation();
    } catch (error) {
      if (alive(token)) mountError(error, () => startCourse(bookHash, true), true);
    } finally {
      starting = false;
    }
  }

  function mountNativeLaunch(sessionId, title) {
    clear();
    const panel = element("section", "pc-panel pc-native-launch");
    panel.append(
      element("p", "pc-eyebrow", "PALIMPSEST COURSE"),
      element("h2", "pc-heading", "Your Teaching chat is open"),
      element("p", "pc-copy", `${title} is ready in LearnHarness. The course, checks, and conversation stay in the native Teaching chat.`),
    );
    const row = element("div", "pc-import-row");
    const open = element("button", "pc-button pc-primary", "Return to Teaching chat");
    open.type = "button";
    open.addEventListener("click", async () => {
      open.disabled = true;
      try {
        await ctx.app.openSession(sessionId);
      } catch (error) {
        if (!signal.aborted) mountError(error, () => mountNativeLaunch(sessionId, title), true);
      }
    });
    const newBook = element("button", "pc-button pc-quiet", "New book");
    newBook.type = "button";
    newBook.addEventListener("click", mountChoose);
    row.append(open, newBook);
    panel.append(row);
    root.append(panel);
  }

  function mountModelSetup(bookHash) {
    clear();
    const panel = element("section", "pc-panel");
    panel.append(
      element("h2", "pc-heading", "Your book is ready"),
      element("p", "pc-copy", "Choose a configured LearnHarness model to open the course. Your import is saved; choosing a model will not import it again."),
    );
    const pickerSlot = element("div", "pc-model-picker");
    panel.append(pickerSlot);
    const open = element("button", "pc-button pc-primary", "Open the course");
    open.type = "button";
    open.disabled = !selectedModel;
    open.addEventListener("click", () => void startCourse(bookHash, true));
    if (ctx.ui?.mountModelPicker) {
      const picker = ctx.ui.mountModelPicker(pickerSlot, {
        value: selectedModel,
        onChange: (value) => { selectedModel = value; open.disabled = false; },
      }, { signal });
      widgets.push(picker);
    } else {
      pickerSlot.append(element("p", "pc-error", "Configure a default model in LearnHarness, then retry."));
    }
    panel.append(open);
    root.append(panel);
  }

  function mountError(error, retry, imported, retryLabel = "Retry") {
    clear();
    const panel = element("section", "pc-panel");
    panel.setAttribute("role", "alert");
    panel.append(
      element("h2", "pc-heading", imported ? "The course is still here" : "We couldn’t open that book"),
      element("p", "pc-copy", imported ? "Your import and course progress are safe. Retry without choosing the file again." : "Nothing else in your library has been changed."),
      element("p", "pc-error", error?.message ?? String(error)),
    );
    const row = element("div", "pc-import-row");
    const retryButton = element("button", "pc-button pc-primary", retryLabel);
    retryButton.type = "button";
    retryButton.addEventListener("click", retry);
    const choose = element("button", "pc-button pc-quiet", "Choose another book");
    choose.type = "button";
    choose.addEventListener("click", mountChoose);
    row.append(retryButton, choose);
    panel.append(row);
    root.append(panel);
  }

  function mountConversation() {
    clear();
    const header = element("header", "pc-course-header");
    const heading = element("div");
    heading.append(
      element("p", "pc-eyebrow", "NOW LEARNING"),
      element("h2", "pc-heading", course?.title ?? "Palimpsest Course"),
      element("p", "pc-copy", course?.current ? `Current section · ${course.current.heading}` : "Course route complete"),
    );
    const newBook = element("button", "pc-button pc-quiet", "New book");
    newBook.type = "button";
    newBook.addEventListener("click", mountChoose);
    header.append(heading, newBook);
    root.append(header);

    transcript = element("div", "pc-transcript");
    transcript.setAttribute("aria-label", "Course conversation");
    transcript.setAttribute("aria-live", "polite");
    root.append(transcript);
    conversationStatus = element("p", "pc-status");
    root.append(conversationStatus);

    retryConversation = element("button", "pc-button", "Retry conversation");
    retryConversation.type = "button";
    retryConversation.hidden = true;
    retryConversation.addEventListener("click", () => void startCourse(course.bookHash, true));
    root.append(retryConversation);

    const composerSlot = element("div", "pc-composer");
    root.append(composerSlot);
    composer = ctx.ui.mountStandardComposer(composerSlot, composerProps(), { signal });
    widgets.push(composer);
    mountRouteDisclosure();
    syncConversation();
  }

  function composerProps() {
    const snapshot = agent?.snapshot;
    const busy = sending || snapshot?.status === "running";
    const model = agent?.model ? { provider: agent.model.provider, id: agent.model.id } : undefined;
    return {
      composer: {
        value: draft,
        onChange: (value) => { draft = value; syncComposer(); },
        onSend: () => void sendMessage(),
        busy,
        onStop: () => void abortConversation(),
        canSend: Boolean(agent?.agentId && draft.trim() && !busy && !snapshot?.pending?.length && snapshot?.status !== "error"),
        placeholder: "Continue the course…",
        autoFocus: true,
      },
      // A managed conversation has a frozen definition. Model selection is for
      // setup/new books, not a misleading per-message switch.
      model: { value: model, onChange: () => {}, disabled: true },
      thinking: { model, value: agent?.model?.thinkingLevel, onChange: () => {}, disabled: true },
      dictation: { onTranscript: (text) => { draft += (draft ? " " : "") + text; syncComposer(); } },
    };
  }

  function syncComposer() {
    composer?.update(composerProps());
  }

  function syncConversation() {
    if (!transcript || !agent?.snapshot) return;
    const snapshot = agent.snapshot;
    for (const widget of messageWidgets.splice(0)) {
      try { widget.dispose(); } catch { /* best-effort */ }
    }
    transcript.replaceChildren();
    const messages = [...(snapshot.messages ?? []), ...(snapshot.partial ? [snapshot.partial] : [])];
    for (const message of messages) {
      if (message.role === "toolResult") continue;
      // The opening prompt is orchestration, not learner-authored prose.
      if (message.role === "user" && typeof message.content === "string" && message.content.startsWith("Begin the Palimpsest course. Your first tool call must be course_state.")) continue;
      const text = messageText(message);
      if (!text) continue;
      const item = element("article", `pc-message pc-message-${message.role}`);
      item.append(element("p", "pc-message-role", message.role === "assistant" ? "Professor" : "You"));
      const body = element("div", "pc-message-text");
      item.append(body);
      if (message.role === "assistant" && ctx.ui?.mountMarkdown) {
        messageWidgets.push(ctx.ui.mountMarkdown(body, { text }, { signal }));
      } else {
        body.textContent = text;
      }
      transcript.append(item);
    }
    if (!transcript.childElementCount) {
      transcript.append(element("p", "pc-opening-placeholder", "Your professor is preparing a page-grounded opening plan…"));
    }
    conversationStatus.textContent = snapshot.status === "running"
      ? "Professor is thinking…"
      : snapshot.status === "error"
        ? `The provider stopped: ${snapshot.error ?? "unknown error"}. Your course is saved; Retry resumes it.`
        : snapshot.status === "interrupted"
          ? "Stopped. Your course is saved; Retry resumes it."
          : "";
    conversationStatus.classList.toggle("pc-error", snapshot.status === "error");
    if (retryConversation) retryConversation.hidden = !["error", "interrupted"].includes(snapshot.status);
    syncComposer();
  }

  async function refreshAgent() {
    if (!agent?.agentId || signal.aborted) return;
    try {
      const current = await ctx.call("courseAgentState", { bookHash: course.bookHash });
      if (signal.aborted || !current?.snapshot) return;
      agent = current;
      syncConversation();
    } catch { /* live hints are best-effort; the persisted view remains usable */ }
  }

  async function sendMessage() {
    const text = draft;
    if (!composerProps().composer.canSend) return;
    sending = true;
    syncComposer();
    try {
      const snapshot = await ctx.call("sendCourseMessage", {
        bookHash: course.bookHash,
        text,
        requestId: newRequestId(),
      });
      if (signal.aborted) return;
      if (draft === text) draft = "";
      agent = { ...agent, snapshot };
      syncConversation();
    } catch (error) {
      if (conversationStatus) conversationStatus.textContent = `Message not sent: ${error?.message ?? error}. Your draft is still here.`;
    } finally {
      sending = false;
      syncComposer();
    }
  }

  async function abortConversation() {
    if (!agent?.agentId) return;
    try {
      await ctx.call("abortCourse", { bookHash: course.bookHash });
      await refreshAgent();
    } catch { /* notification/resync will reconcile the authoritative state */ }
  }

  function mountRouteDisclosure() {
    const details = element("details", "pc-route-details");
    details.append(element("summary", undefined, "Course route & source page"));
    if (course?.current) {
      const row = course.route?.find((item) => item.sectionId === course.current.sectionId);
      if (row?.pages?.length) {
        const link = element("a", "pc-source-link", `Open page ${row.pages[0]} in Palimpsest Reader`);
        link.href = sourceLink(course.bookHash, row.pages[0]);
        link.rel = "noopener noreferrer";
        details.append(link);
      }
    }
    const routeSlot = element("div", "pc-route");
    details.append(routeSlot);
    root.append(details);
    if (ctx.ui?.mountTree && course?.route) {
      const handle = ctx.ui.mountTree(routeSlot, {
        label: `Course route for ${course.title}`,
        rows: course.route.map((row) => ({
          key: `section-${row.sectionId}`,
          content: row.heading,
          cells: {
            status: row.status,
            pages: row.pages?.length ? `p. ${row.pages.join(", ")}` : "—",
            ...(row.status === "skipped" && row.skip ? { undo: undoButton(row.skip.skipId) } : {}),
          },
        })),
        columns: [{ key: "status", header: "Status", width: "12em" }, { key: "pages", header: "Pages", width: "8em" }, { key: "undo", header: "", width: "7em" }],
      }, { signal });
      widgets.push(handle);
    }
  }

  function undoButton(skipId) {
    return (slot, rowSignal) => {
      const button = element("button", "pc-button pc-undo", "Undo skip");
      button.type = "button";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await ctx.call("undoSkip", { skipId });
          course = await ctx.call("courseState");
          if (!signal.aborted) mountConversation();
        } catch { button.disabled = false; }
      }, { signal: rowSignal });
      slot.append(button);
    };
  }

  const offNotification = ctx.onNotification?.((event) => {
    if (event.topic === "agents-changed") void refreshAgent();
  }) ?? (() => {});
  const offResync = ctx.onResync?.(() => void bootstrap()) ?? (() => {});
  void bootstrap();
  return dispose;
}

function messageText(message) {
  if (typeof message.content === "string") return message.content;
  return (message.content ?? []).map((part) => {
    if (part.type === "text") return part.text;
    return "";
  }).filter(Boolean).join("\n");
}

async function fileToBase64(file) {
  const bytes = await file.arrayBuffer();
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    binary += String.fromCharCode(...new Uint8Array(bytes, i, Math.min(chunk, bytes.byteLength - i)));
  }
  return btoa(binary);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

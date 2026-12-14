# Palimpsest Course — LearnHarness plugin

Turn an **hpub book into a guided course** inside [LearnHarness](https://github.com/amosblomqvist/learnharness): the book's own order is the route, the professor meets you at the first unfinished section, every check carries a page anchor, and every error names a wrong reading — never the person.

This is a **trusted local external plugin**. It does not fork or patch the host; upstream LearnHarness updates apply cleanly.

## What it does

- **Open and begin.** Choose a standalone `.hpub` (exported from Palimpsest), then one flow imports it and uses the public host contract to create and open a native **Teaching** chat titled for the book, seeded with `Start my Palimpsest course on <title>.` The book library has explicit **Start course** / **Resume course** actions; merely opening the library never creates a chat. Discovery is a quiet accelerator only after a Palimpsest books folder is configured.
- **Older-host fallback without data loss.** Only when `ctx.app.createSession` is unavailable, the plugin retains its managed-conversation implementation. New managed conversations use LearnHarness's configured strong-model default. If none exists, the import stays intact and the host model picker resumes the same idempotent start. Provider errors retain the book, course, and draft with Stop/Retry; there is no silent model fallback. Native Teaching chats use the host's own model and conversation UI.
- **Book-ordered route with undoable smart skips.** The TOC is the curriculum; skips are recorded recommendations you can undo, never deletions. **LearnHarness owns progression** — the plugin supplies evidence, never an exit rule.
- **One host-native question type** (`palimpsest-check`) with a confidence tap — *sure / think-so / guessing* — carried inside the plugin answer payload (the host's native confidence field is quiz-only). The host latches the attempt, validates, grades, and saves the envelope; the plugin never submits.
- **Deterministic misconception diagnosis.** A wrong answer is matched against seeded misconception hypotheses; a match names the wrong reading with its page-cited counterexample passage, or the plugin honestly falls back (one-corner hint). No LLM in the grading path.
- **Provenance discipline.** The `course_state` teacher tool returns only whitelisted page anchors; every book-anchored claim cites a real page.
- **Source-page deep links** back into Palimpsest Reader (`readest://book/<hash>?page=N`). Exact-page CFI opening needs a small reader-side page→CFI helper; until then the link opens the book and the UI says so.
- **Versioned additive event log** (`data/events.jsonl`) with stable, idempotent event IDs. Import, attempt, diagnosis, skip/undo, capability gained, and session end are recorded; the ledger is a pure rebuild from the log. The plugin never writes host learning files.

## Layout

```
dist/                  the runtime package (backend: authored plain JS; frontend: assembled)
  manifest.json        apiVersion 1, id palimpsest-course
  main.js              frontend entry: single ES module (host serves it at /assets/main.js)
  backend.cjs          backend entry: bridge handles, older-host managed fallback, question type, teacher tool
  styles.css           host-theme launcher, fallback conversation, route, and confidence-answer styles
  lib/                 backend modules (agent fallback, hpub, zip, book, route, events, diagnose, teach, handlers, store)
src/frontend/          readable frontend sources (view, renderer, deeplink, activate)
fixtures/
  tiny-book.hpub       synthetic 3-section hpub for tests (regenerate: node fixtures/make-tiny-book.mjs)
tests/                 offline unit tests (node --test)
scripts/
  build.mjs            assembles dist/main.js from src/frontend + validates the package
  host-smoke.mjs       host-level smoke: disposable profile + loopback provider + real browser
  install-plugin-local.mjs  explicit-root source installer, copied from upstream LearnHarness
  install-macos.command   no-Node release installer; backups + validation
  uninstall-macos.command removes code, preserves state, and makes a backup
  macos-common.sh         shared manifest/path safety checks
  package-release.mjs     builds a versioned public ZIP + SHA256SUMS
.github/workflows/        cross-platform CI and exact-tag GitHub releases
```

## Install

### 1. Prebuilt macOS archive (recommended)

No Node.js, npm, or source checkout is needed. The default desktop data root is:

```text
~/Library/Application Support/LearnHarness/data
```

1. Fully quit LearnHarness.
2. From the [latest GitHub release](https://github.com/KarsAreKars/palimpsest-course/releases/latest), download `palimpsest-course-<version>-macos.zip` **and** `SHA256SUMS` into the same folder.
3. Verify the download in Terminal before opening it (adjust `cd` if needed):

   ```bash
   cd ~/Downloads
   shasum -a 256 -c SHA256SUMS
   ```

   Do not install an archive unless this reports `OK`.
4. Double-click the ZIP to extract it, open the versioned folder, and double-click **`install.command`**. If macOS asks for confirmation after you have verified the checksum, use **Open**. The command validates the manifest, API/version fields, and runtime files before changing the installation.
5. In LearnHarness, leave Restricted mode, open **Settings → Community plugins**, click **Refresh**, and enable **Palimpsest Course** if necessary. **Fully quit and restart LearnHarness** after installing or updating; Refresh discovers files but does not reload already-loaded code.

The installer replaces only `plugins/palimpsest-course/dist/`. Existing `data/` (books, route, conversations' plugin state, and event log) stays in place. Before an update it copies the whole existing plugin and state to:

```text
<learning data>/plugin-backups/palimpsest-course/<UTC timestamp>.<unique>/palimpsest-course/
```

Backups can contain private imported books and course history; protect them accordingly. The scripts never read provider credentials or course contents, and never dump environment variables or print credentials/course contents. To remove the plugin, quit LearnHarness and double-click **`uninstall.command`** in the same verified release folder. It makes another full backup, removes only `dist/`, and retains `plugins/palimpsest-course/data/` for a future reinstall. Restart LearnHarness to unload the plugin. Course data is never deleted by either script.

For a custom/profile data location, pass the **data root**, not its `plugins` child:

```bash
./install.command "/path/to/LearnHarness/data"
# LH_DATA_DIR is also honored when no argument is supplied.
```

### 2. Install from source

Use this path for development or non-macOS setups. LearnHarness loads community plugins from `<learning data>/plugins/<id>/`; reveal the folder through desktop **Settings → Community plugins → folder button**. Fully quit LearnHarness and leave Restricted mode, then run:

```bash
npm ci
npm test
npm run install:local -- "<learning data>/plugins"
```

The explicit plugins directory must already exist. The source installer validates and stages the package, refuses symlinks/non-distributable files, and replaces only `dist/`, preserving `data/`. Refresh Community plugins, enable **Palimpsest Course**, and fully restart LearnHarness. Optional: point the plugin's Settings page at your Palimpsest books folder for discovery.

## Native Teaching chat vs. stock-host managed fallback

- **Hosts with the public `ctx.app.createSession` contract:** Start creates a native **Teaching** chat with the book title and the seed `Start my Palimpsest course on <title>.`, registers its id, and opens it with `ctx.app.openSession`. Resume opens that registered chat rather than creating another. LearnHarness owns the model, conversation UI, persistence, and progression. No private chat/session API or native-chat-file write is used.
- **Stock/older hosts without `createSession`:** the plugin uses its managed-conversation fallback through public host agent/catalog contracts. It uses LearnHarness's configured strong-model default, or asks you to choose a configured model. It never silently substitutes a weaker model. A missing model or provider error leaves the imported book, route, and draft intact; Retry resumes the same idempotent start without importing again.

## Book library: Start and Resume

1. Open **Palimpsest Course**. The first view is the **Course library**; opening it alone does not start a model or create a conversation.
2. Choose **Choose a Palimpsest book (.hpub)** to import a standalone export. If a Palimpsest books folder is configured in Settings, **Discover from configured folder** is an optional accelerator.
3. Each library card shows the book and its current section. Choose **Start course** for a book without a registered native session. A newly imported book enters the same start flow.
4. Choose **Resume course** to reopen the existing native Teaching chat, or continue the managed fallback conversation on an older host. The current section and prior course state are retained.
5. Use **New book** to return to the library explicitly. **Return to Teaching chat** reopens a just-started native session.

## Troubleshooting

- **The plugin does not appear:** confirm the path is exactly `plugins/palimpsest-course/dist/manifest.json` (without an extra nested release folder), leave Restricted mode, click **Refresh**, enable the plugin, and fully restart LearnHarness.
- **An update does not change behavior:** Refresh is not a code reload. Fully quit and reopen LearnHarness after every install, update, or uninstall.
- **The installer rejects the archive:** re-download both release assets and verify `SHA256SUMS`; do not bypass a failed checksum or invalid manifest/version. Also check that you passed the LearnHarness **data root**, not the `plugins` directory.
- **The installer refuses a symlink or special file:** this is a deliberate safety stop. It does not follow the link or delete its target. Move/repair the unexpected installation yourself, then rerun the verified installer.
- **The stock-host flow asks for a model:** configure a strong/default model in LearnHarness, then Retry or Open the course. The import is already saved. Provider failures likewise retain state and offer Stop/Retry.
- **You need the previous installation or course state after uninstall:** look under `<learning data>/plugin-backups/palimpsest-course/`. Uninstall also leaves the active plugin's `data/` directory in place.
- **A source-page link opens only the book:** exact-page CFI opening requires the reader-side page→CFI helper described above; the current link and UI intentionally do not pretend otherwise.

## Develop

```bash
npm install
npm test         # offline unit + release/install safety tests
npm run build    # validates dist/ structure
npm run package  # writes release/<name>-<version>-macos.zip + SHA256SUMS
```

The package task rebuilds and validates `dist/`, requires matching `package.json` and manifest versions, and refuses symlinks, state, dependencies, and credential-shaped files. GitHub Actions runs the tests/package checks on Ubuntu and macOS. A tag matching `v<dist/manifest.json version>` triggers the macOS release workflow, which verifies the tag/version match and checksum before publishing both release assets.

## Boundaries

- No core fork, no upstream patches, no private chat/session APIs, and no writes to native chat files. Native launch uses only `ctx.app.createSession({kind:'teach', title, input})` followed by `ctx.app.openSession(id)`. The managed fallback and its model definitions use the public host agent/catalog contracts only on older hosts; native learning data remains read-only.
- No second settings universe (one Settings page with book/local toggles only).
- No mandatory Palimpsest installation — standalone import works alone; discovery is an accelerator.
- No upfront diagnostic, no gamification, no scores or streaks, no trait language — process language only.
- No runtime student simulator in the lesson path.

## License

MIT for this plugin's own code. `scripts/install-plugin-local.mjs` is copied from upstream LearnHarness (AGPL-3.0-only); see NOTICE.

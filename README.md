# Palimpsest Course — LearnHarness plugin

Turn an **hpub book into a guided course** inside [LearnHarness](https://github.com/amosblomqvist/learnharness): the book's own order is the route, the professor meets you at the first unfinished section, every check carries a page anchor, and every error names a wrong reading — never the person.

This is a **trusted local external plugin**. It does not fork or patch the host; upstream LearnHarness updates apply cleanly.

## What it does

- **Open and begin.** Import a standalone `.hpub` (exported from Palimpsest) or discover one from your Palimpsest books folder. No quiz wall, no setup ceremony. The first lesson opens at the first unfinished section.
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
  backend.cjs          backend entry: bridge handles, question type, teacher tool
  styles.css
  lib/                 backend modules (hpub, zip, book, route, events, diagnose, teach, handlers, store)
src/frontend/          readable frontend sources (view, renderer, deeplink, activate)
fixtures/
  tiny-book.hpub       synthetic 3-section hpub for tests (regenerate: node fixtures/make-tiny-book.mjs)
tests/                 offline unit tests (node --test)
scripts/
  build.mjs            assembles dist/main.js from src/frontend + validates the package
  host-smoke.mjs       host-level smoke: disposable profile + loopback provider + real browser
  install-plugin-local.mjs  copied unmodified from upstream LearnHarness
```

## Install (local)

LearnHarness loads community plugins from `<learning data>/plugins/<id>/` — reveal it via desktop **Settings → Community plugins → folder button**. Exit Restricted mode, then:

```bash
npm run install:local -- "<learning data>/plugins"
```

Refresh the plugin list in Settings, enable **Palimpsest Course**, and restart LearnHarness (already-loaded code needs a restart; Refresh only discovers). Optional: point the plugin's Settings page at your Palimpsest books folder for discovery.

Updates replace only `dist/`; your `data/` (imported books, event log) is preserved.

## Develop

```bash
npm install
npm test         # offline unit tests (node:test + linkedom)
npm run build    # validates dist/ structure
```

## Boundaries

- No core fork, no upstream patches, no second settings universe (one Settings page with book/local toggles only).
- No mandatory Palimpsest installation — standalone import works alone; discovery is an accelerator.
- No upfront diagnostic, no gamification, no scores or streaks, no trait language — process language only.
- No runtime student simulator in the lesson path.

## License

MIT for this plugin's own code. `scripts/install-plugin-local.mjs` is copied from upstream LearnHarness (AGPL-3.0-only); see NOTICE.

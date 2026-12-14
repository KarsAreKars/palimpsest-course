/** Plugin-owned storage layout under ctx.dataDirectory.
 *  Host-reserved subpaths (data/agents/, data/tasks/, data/usage.jsonl) are
 *  never touched. All writes are atomic (temp + rename). */

const fs = require("node:fs");
const path = require("node:path");

function paths(dataDirectory) {
  return {
    root: dataDirectory,
    books: path.join(dataDirectory, "books"),
    events: path.join(dataDirectory, "events.jsonl"),
    ledger: path.join(dataDirectory, "ledger.json"),
    route: path.join(dataDirectory, "route.json"),
    course: path.join(dataDirectory, "course.json"),
    agentDefinitions: path.join(dataDirectory, "agent-definitions.json"),
    settings: path.join(dataDirectory, "settings.json"),
  };
}

/** Atomic JSON write; nothing partial is left behind on failure. */
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const staging = file + ".partial";
  fs.writeFileSync(staging, JSON.stringify(value, null, 2));
  fs.renameSync(staging, file);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

const DEFAULT_SETTINGS = {
  palimpsestFolder: "",   // folder scanned for *.hpub (Palimpsest library path)
  telemetry: false,       // local reading telemetry — off unless the learner opts in
  experiments: false,     // experimental beats, all behind this flag
};

function loadSettings(pathsObj) {
  const saved = readJson(pathsObj.settings, {});
  return { ...DEFAULT_SETTINGS, ...(saved && typeof saved === "object" ? saved : {}) };
}

function saveSettings(pathsObj, settings) {
  writeJsonAtomic(pathsObj.settings, { ...DEFAULT_SETTINGS, ...settings });
}

module.exports = { paths, writeJsonAtomic, readJson, loadSettings, saveSettings, DEFAULT_SETTINGS };

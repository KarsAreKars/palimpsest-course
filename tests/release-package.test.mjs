import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { listZip } = require("../dist/lib/zip.cjs");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "dist", "manifest.json"), "utf8"));
const bundleName = `palimpsest-course-${manifest.version}`;
const archiveName = `${bundleName}-macos.zip`;
const stateSecret = "synthetic-course-state-must-not-be-printed";

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: "utf8", ...options });
}

function mockPlutil(directory) {
  // Linux CI has no macOS plutil. This strict test double covers only the two
  // commands used by the scripts; macOS CI exercises the real implementation.
  const executable = path.join(directory, "plutil");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(executable, `#!${process.execPath}\nconst fs = require("node:fs");\nconst args = process.argv.slice(2);\ntry {\n  const file = args.at(-1);\n  const value = JSON.parse(fs.readFileSync(file, "utf8"));\n  if (args[0] === "-lint") process.exit(0);\n  if (args[0] !== "-extract" || args[2] !== "raw") process.exit(2);\n  if (!Object.hasOwn(value, args[1])) process.exit(1);\n  const result = value[args[1]];\n  if (result === null || !["string", "number", "boolean"].includes(typeof result)) process.exit(1);\n  process.stdout.write(String(result));\n} catch { process.exit(1); }\n`, { mode: 0o755 });
  return directory;
}

function distFiles(directory, prefix = "") {
  return fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? distFiles(path.join(directory, entry.name), relative) : [relative];
  });
}

function backupDirectories(dataRoot) {
  const backups = path.join(dataRoot, "plugin-backups", "palimpsest-course");
  return fs.existsSync(backups) ? fs.readdirSync(backups).sort().map(name => path.join(backups, name)) : [];
}

test("public release archive and macOS install safety", async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "palimpsest-release-test-"));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const output = path.join(temporary, "output");
  const packaged = run(process.execPath, [path.join(root, "scripts", "package-release.mjs"), "--output-dir", output], { cwd: root });
  assert.equal(packaged.status, 0, packaged.stderr);
  const archive = path.join(output, archiveName);
  assert.ok(fs.existsSync(archive));

  await t.test("archive contains only runtime, installer, and license/readme files with a valid checksum", () => {
    const entries = listZip(fs.readFileSync(archive)).map(entry => entry.name).filter(name => !name.endsWith("/")).sort();
    const expected = [
      "README.md", "LICENSE", "NOTICE", "install.command", "uninstall.command", "macos-common.sh",
      ...distFiles(path.join(root, "dist")).map(name => `dist/${name}`),
    ].map(name => `${bundleName}/${name}`).sort();
    assert.deepEqual(entries, expected);
    assert.ok(!entries.some(name => /(?:^|\/)(?:data|node_modules|\.git|\.env|auth\.json)(?:\/|$)/.test(name)));
    const checksumLine = fs.readFileSync(path.join(output, "SHA256SUMS"), "utf8");
    const checksum = crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
    assert.equal(checksumLine, `${checksum}  ${archiveName}\n`);
  });

  const extracted = path.join(temporary, "extracted");
  execFileSync("unzip", ["-q", archive, "-d", extracted]);
  const bundle = path.join(extracted, bundleName);
  for (const name of ["install.command", "uninstall.command", "macos-common.sh"]) {
    assert.ok(fs.statSync(path.join(bundle, name)).mode & 0o100, `${name} must be executable after extraction`);
  }
  const bin = mockPlutil(path.join(temporary, "bin"));
  const baseEnvironment = {
    ...process.env,
    PATH: process.platform === "darwin" ? process.env.PATH : `${bin}:${process.env.PATH}`,
    SYNTHETIC_PROVIDER_SECRET: stateSecret,
  };
  const invoke = (script, dataRoot, home) => run("bash", [path.join(bundle, script), ...(dataRoot ? [dataRoot] : [])], {
    env: { ...baseEnvironment, ...(home ? { HOME: home, LH_DATA_DIR: "" } : {}) },
  });

  await t.test("fresh install uses an explicit root, update preserves state and backs up old code/state", () => {
    const dataRoot = path.join(temporary, "custom data with spaces");
    const first = invoke("install.command", dataRoot);
    assert.equal(first.status, 0, first.stderr);
    const plugin = path.join(dataRoot, "plugins", "palimpsest-course");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(plugin, "dist", "manifest.json"), "utf8")), manifest);
    assert.match(first.stdout, /Fully quit and restart LearnHarness/);
    assert.equal(first.stdout.includes(stateSecret) || first.stderr.includes(stateSecret), false);

    const state = path.join(plugin, "data", "events.jsonl");
    fs.mkdirSync(path.dirname(state), { recursive: true });
    fs.writeFileSync(state, `${stateSecret}\n`);
    fs.writeFileSync(path.join(plugin, "dist", "old-only.txt"), "old code");
    const second = invoke("install.command", dataRoot);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(fs.readFileSync(state, "utf8"), `${stateSecret}\n`);
    assert.equal(fs.existsSync(path.join(plugin, "dist", "old-only.txt")), false);
    const backups = backupDirectories(dataRoot);
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(path.join(backups[0], "palimpsest-course", "dist", "old-only.txt"), "utf8"), "old code");
    assert.equal(fs.readFileSync(path.join(backups[0], "palimpsest-course", "data", "events.jsonl"), "utf8"), `${stateSecret}\n`);
    assert.equal(second.stdout.includes(stateSecret) || second.stderr.includes(stateSecret), false);

    const removed = invoke("uninstall.command", dataRoot);
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(fs.existsSync(path.join(plugin, "dist")), false);
    assert.equal(fs.readFileSync(state, "utf8"), `${stateSecret}\n`);
    assert.equal(backupDirectories(dataRoot).length, 2);
    assert.equal(removed.stdout.includes(stateSecret) || removed.stderr.includes(stateSecret), false);
    assert.match(removed.stdout, /Fully quit and restart LearnHarness/);
  });

  await t.test("no argument locates the default LearnHarness data root", () => {
    const home = path.join(temporary, "default home");
    fs.mkdirSync(home, { recursive: true });
    const installed = invoke("install.command", null, home);
    assert.equal(installed.status, 0, installed.stderr);
    const expected = path.join(home, "Library", "Application Support", "LearnHarness", "data", "plugins", "palimpsest-course", "dist", "manifest.json");
    assert.ok(fs.existsSync(expected));
  });

  await t.test("invalid manifest version is rejected before the data root is created", () => {
    const invalid = path.join(temporary, "invalid-package");
    fs.cpSync(bundle, invalid, { recursive: true });
    const invalidManifest = path.join(invalid, "dist", "manifest.json");
    fs.writeFileSync(invalidManifest, JSON.stringify({ ...manifest, version: "0.1" }));
    const dataRoot = path.join(temporary, "must-not-be-created");
    const result = run("bash", [path.join(invalid, "install.command"), dataRoot], { env: baseEnvironment });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /version must be numeric x\.y\.z/);
    assert.equal(fs.existsSync(dataRoot), false);
  });

  await t.test("installed dist symlink is refused without touching its target", () => {
    const dataRoot = path.join(temporary, "symlink-root");
    assert.equal(invoke("install.command", dataRoot).status, 0);
    const plugin = path.join(dataRoot, "plugins", "palimpsest-course");
    const outside = path.join(temporary, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "keep.txt"), "untouched");
    fs.rmSync(path.join(plugin, "dist"), { recursive: true });
    fs.symlinkSync(outside, path.join(plugin, "dist"));
    const result = invoke("install.command", dataRoot);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing to back up|Refusing a symlink/);
    assert.equal(fs.readFileSync(path.join(outside, "keep.txt"), "utf8"), "untouched");
    assert.equal(fs.lstatSync(path.join(plugin, "dist")).isSymbolicLink(), true);
  });

  await t.test("all packaged shell files pass bash syntax validation", () => {
    for (const name of ["install.command", "uninstall.command", "macos-common.sh"]) {
      const result = run("bash", ["-n", path.join(bundle, name)]);
      assert.equal(result.status, 0, result.stderr);
    }
  });
});

/** Build the public macOS ZIP and its SHA-256 checksum manifest.
 * Usage: npm run package -- [--output-dir release]
 * The ZIP contains one versioned folder with dist/ and double-clickable
 * install.command/uninstall.command files. No course data or dependencies
 * are included. */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (args.length !== 0 && (args.length !== 2 || args[0] !== "--output-dir")) {
  throw new Error("Usage: node scripts/package-release.mjs [--output-dir <directory>]");
}
const output = path.resolve(args[1] ?? path.join(root, "release"));
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function assertPlainPackage(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Refusing package symlink: ${path.relative(root, filename)}`);
    if (entry.isDirectory()) {
      if (["data", "node_modules", ".git"].includes(entry.name)) throw new Error(`Refusing non-distributable directory: ${entry.name}`);
      assertPlainPackage(filename);
    } else {
      if (!entry.isFile()) throw new Error(`Refusing special package file: ${path.relative(root, filename)}`);
      if (/^(?:\.env(?:\..*)?|auth\.json|.*-credentials\.json.*)$/.test(entry.name)) throw new Error(`Refusing non-distributable file: ${entry.name}`);
    }
  }
}

execFileSync(process.execPath, [path.join(root, "scripts", "build.mjs")], { cwd: root, stdio: "inherit" });
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(root, "dist", "manifest.json"), "utf8"));
if (manifest.id !== "palimpsest-course") throw new Error("Unexpected plugin id in dist/manifest.json");
if (!versionPattern.test(pkg.version) || !versionPattern.test(manifest.version)) throw new Error("Package and manifest versions must be numeric x.y.z");
if (pkg.version !== manifest.version) throw new Error(`package.json (${pkg.version}) and dist/manifest.json (${manifest.version}) versions differ`);
assertPlainPackage(path.join(root, "dist"));

const bundle = `palimpsest-course-${manifest.version}`;
const archiveName = `${bundle}-macos.zip`;
const stage = fs.mkdtempSync(path.join(os.tmpdir(), "palimpsest-course-release-"));
try {
  const bundleDir = path.join(stage, bundle);
  fs.mkdirSync(bundleDir);
  fs.cpSync(path.join(root, "dist"), path.join(bundleDir, "dist"), { recursive: true, dereference: false });
  for (const [source, destination] of [
    ["scripts/install-macos.command", "install.command"],
    ["scripts/uninstall-macos.command", "uninstall.command"],
    ["scripts/macos-common.sh", "macos-common.sh"],
    ["README.md", "README.md"],
    ["LICENSE", "LICENSE"],
    ["NOTICE", "NOTICE"],
  ]) {
    const target = path.join(bundleDir, destination);
    fs.copyFileSync(path.join(root, source), target);
    if (destination.endsWith(".command") || destination.endsWith(".sh")) fs.chmodSync(target, 0o755);
  }

  fs.mkdirSync(output, { recursive: true });
  const archive = path.join(output, archiveName);
  fs.rmSync(archive, { force: true });
  // zip preserves the executable bits needed by Finder's double-click flow.
  execFileSync("zip", ["-X", "-q", "-r", archive, bundle], { cwd: stage, stdio: "inherit" });
  const checksum = crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  const checksums = path.join(output, "SHA256SUMS");
  fs.writeFileSync(checksums, `${checksum}  ${archiveName}\n`, { mode: 0o644 });
  console.log(`Packaged ${manifest.id}@${manifest.version}: ${archive}`);
  console.log(`SHA-256 manifest: ${checksums}`);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}

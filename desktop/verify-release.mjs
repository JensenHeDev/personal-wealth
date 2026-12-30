// Check the final NSIS wrappers, not just electron-builder's staging directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import asar from "@electron/asar";
import { expectedRevision, revision } from "../tests/pwa-assets.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const { version, productName, build } = JSON.parse(readFileSync(join(root, "desktop/package.json")));
const dist = resolve(process.argv[2] || join(root, "desktop/dist"));
const temp = mkdtempSync(join(tmpdir(), "ledger-release-"));
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const extract = (file, destination, ...entries) => execFileSync("7z", [
  "x", "-y", "-o" + destination, file, ...entries,
], { windowsHide: true, stdio: ["ignore", "ignore", "inherit"] });
const checksums = [];

try {
  assert.equal(revision, expectedRevision, "PWA revision mismatch");
  let payloadHash;
  for (const type of ["Setup", "Portable"]) {
    const name = `Personal-Ledger-${type}-${version}.exe`;
    const binary = join(dist, name);
    const target = join(temp, type);
    extract(binary, target, "$PLUGINSDIR/app-64.7z");
    const archive = join(target, "$PLUGINSDIR/app-64.7z");
    const digest = hash(archive);
    if (!payloadHash) {
      payloadHash = digest;
      extract(archive, join(temp, "app"));
    }
    assert.equal(digest, payloadHash, "Installer and portable payloads differ");
    checksums.push(hash(binary) + "  " + name);
  }

  const exe = productName + ".exe";
  assert.equal(hash(join(temp, "app", exe)), hash(join(dist, "win-unpacked", exe)));
  const resources = join(temp, "app/resources");
  const archive = join(resources, "app.asar");
  const packaged = JSON.parse(asar.extractFile(archive, "package.json"));
  assert.equal(packaged.version, version);
  assert.equal(packaged.main, "main.mjs");
  const files = [...build.files.filter(file => !file.includes("*")), "assets/icon.ico", "assets/icon.png"];
  for (const file of files) {
    assert.ok(asar.extractFile(archive, file).equals(readFileSync(join(root, "desktop", file))), file);
  }
  const entries = asar.listPackage(archive).map(name => name.replaceAll("\\", "/").slice(1));
  assert.deepEqual(entries.sort(), [...files, "assets", "package.json"].sort());
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "public", "server"],
    { cwd: root, encoding: "utf8", windowsHide: true }).split("\0").filter(Boolean);
  const included = ["public", "server"].flatMap(dir =>
    readdirSync(join(resources, dir), { recursive: true, withFileTypes: true })
      .filter(entry => !entry.isDirectory())
      .map(entry => join(entry.parentPath, entry.name).slice(resources.length + 1).replaceAll("\\", "/")));
  assert.deepEqual(included.sort(), tracked.sort(), "Unexpected or missing public/server files");
  for (const file of tracked) assert.equal(hash(join(resources, file)), hash(join(root, file)), file);
  writeFileSync(join(dist, "SHA256SUMS.txt"), checksums.join("\n") + "\n");
  console.log(`PASS Windows ${version}: both x64 payloads match, ${tracked.length} resources checked`);
  console.log(checksums.join("\n"));
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}

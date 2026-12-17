import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";

const [bundle, producer] = process.argv.slice(2);
const read = (file) => JSON.parse(fs.readFileSync(file));
const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
const query = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const git = (...args) => query("git", "-C", "source", ...args);
const policy = read("policy.json");
const tools = {
  node: process.version,
  bun: query("bun", "--version"),
  stock: query(process.env.PNPM_STOCK, "--version"),
  platform: query(process.env.PNPM_PLATFORM, "--version"),
};
assert.deepEqual(tools, policy.tools);
assert.equal(hash(bundle), policy.bundle);
run("git", "clone", "--branch", "sdk-reviewed", bundle, "source");
run("git", "-C", "source", "fsck", "--connectivity-only", "--no-dangling");
run("git", "-C", "source", "merge-base", "--is-ancestor", policy.stable, policy.source);
run("git", "-C", "source", "diff", "--check", policy.stable, policy.source);
function clean() {
  assert.equal(git("rev-parse", "HEAD"), policy.source);
  assert.equal(git("rev-parse", "origin/sdk-retained-input"), policy.retained);
  assert.equal(git("status", "--porcelain", "--ignored", "--untracked-files=all"), "");
  assert(
    !git("ls-files", "-v")
      .split("\n")
      .some((line) => /^[a-zS] /.test(line)),
  );
}
clean();
run("python3", "source/scripts/maintained-sdk/build.py", "verified");
clean();
const inventory = "verified/stable-sdk/candidate-artifact-inventory.json";
assert.equal(hash(inventory), policy.inventory);
const { evidence } = await import("./evidence.mjs");
const results = evidence("verified");
assert.deepEqual(results, read("expected-results.json"));
run(process.execPath, "--test", "export-controls.test.mjs");
clean();
const locks = [
  "stock-tools/package-lock.json",
  "platform-tools/package-lock.json",
  "verified/assembly/pnpm-lock.yaml",
  "verified/platform/pnpm-lock.yaml",
];
assert.equal(hash(locks[2]), hash("source/pnpm-lock.yaml"));
assert.equal(hash(locks[3]), hash("source/scripts/maintained-sdk/platform/pnpm-lock.yaml"));
const { sourceSeal, directoryIdentity, files } = read(inventory);
const receipt = {
  contract: "livestore-local-sdk-verification-v1",
  producer,
  ...policy,
  locks: Object.fromEntries(locks.map((file) => [file, hash(file)])),
  sourceSeal,
  directoryIdentity,
  files,
  results,
};
const pending = "receipt.pending";
fs.writeFileSync(pending, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
// A hard link publishes a complete receipt and fails atomically if evidence already exists.
fs.linkSync(pending, "receipt.json");
fs.unlinkSync(pending);
console.log("Receipt SHA-256", hash("receipt.json"));

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import {
  fileVector,
  hash,
} from "./verified/maintained/scripts/fork-qualification/qualification-observations.mts";
import { sdkNames } from "./verified/maintained/scripts/fork-qualification/qualification-recipe.mts";
import { writeSdkExport } from "./verified/maintained/scripts/standalone/export-sdk.ts";
const root = "verified/payload";
const output = "verified/stable-sdk";
const head = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const raw = fs.readFileSync(output + "/candidate-artifact-inventory.json");
const inventory = JSON.parse(raw);
const sha = (v) => hash(JSON.stringify(v));
function check(dir) {
  assert.deepEqual(fs.readdirSync(dir).sort(), ["candidate-artifact-inventory.json", "packages"]);
  assert.deepEqual(fs.readdirSync(dir + "/packages"), ["@livestore"]);
  assert.deepEqual(
    fs.readdirSync(dir + "/packages/@livestore").sort(),
    sdkNames.map((n) => n.split("/")[1]).sort(),
  );
  const packages = inventory.packages.map(({ name }) => {
    const base = dir + "/packages/" + name;
    const names = fs
      .readdirSync(base, { recursive: true })
      .filter((p) => !fs.lstatSync(base + "/" + p).isDirectory());
    const files = fileVector(base, names);
    return { name, sha256: sha(files), files };
  });
  assert.deepEqual(packages, inventory.packages);
  assert.deepEqual(
    packages.map((p) => p.name),
    sdkNames,
  );
  assert.equal(
    packages.reduce((n, p) => n + p.files.length, 0),
    inventory.files,
  );
  assert.equal(
    sha(packages.map(({ name, sha256 }) => ({ name, sha256 }))),
    inventory.directoryIdentity,
  );
  assert.deepEqual(fs.readFileSync(dir + "/candidate-artifact-inventory.json"), raw);
}
test("all payload files, permissions, package hashes, identity and source inputs", () => {
  check(output);
  const inputs = ["revision", "assembly/pnpm-lock.yaml", "platform/pnpm-lock.yaml", "export.mjs"];
  assert.equal(
    sha([
      inventory.directoryIdentity,
      ...inputs.map((p) => [p, hash(fs.readFileSync("verified/" + p))]),
    ]),
    inventory.sourceSeal,
  );
  assert.equal(hash(raw), JSON.parse(fs.readFileSync("policy.json")).inventory);
});
function scratch(t) {
  const dir = fs.mkdtempSync("export-check-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("real clean snapshot emits byte-identical output and rejects replacement", (t) => {
  const dest = scratch(t) + "/sdk";
  const emit = () => writeSdkExport({ root, head, output: dest, inventory });
  emit();
  assert.throws(emit, { code: "EEXIST" });
  check(dest);
});
for (const key of ["mode", "bytes", "sha256", "head"])
  test("reject stale " + key + " and leave no incomplete receipt", (t) => {
    const dest = scratch(t) + "/sdk";
    const changed = structuredClone(inventory);
    const file = changed.packages[0].files[1];
    if (key !== "head") file[key] = key === "sha256" ? "0".repeat(64) : file[key] + 1;
    assert.throws(
      () =>
        writeSdkExport({
          root,
          head: key === "head" ? "0".repeat(40) : head,
          output: dest,
          inventory: changed,
        }),
      /Pack-selected file changed|Git HEAD changed/,
    );
    assert(!fs.existsSync(dest));
  });
test("selection rejects traversal, external and local symlinks", (t) => {
  const dir = scratch(t);
  fs.writeFileSync(dir + "/data", "fixture");
  fs.symlinkSync("data", dir + "/alias");
  const outside = scratch(t) + "/external";
  fs.writeFileSync(outside, "external fixture");
  fs.symlinkSync("../" + outside, dir + "/escape");
  for (const p of ["alias", "escape", "../" + outside, "/tmp"])
    assert.throws(
      () => fileVector(dir, [p]),
      /regular files|escapes owner|Escaped payload|relative payload/,
    );
});

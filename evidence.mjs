import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  consumerGraph,
  hash,
} from "./verified/maintained/scripts/fork-qualification/qualification-observations.mts";
import { sdkNames } from "./verified/maintained/scripts/fork-qualification/qualification-recipe.mts";

const digest = (data) => hash(JSON.stringify(data));
const read = (file) => JSON.parse(fs.readFileSync(file));
const graph = (folder, names) => {
  const nodes = consumerGraph(names.map((name) => ({ root: folder + "/packages/" + name })));
  const ids = new Map([...nodes.keys()].map((root, i) => [root, i]));
  const rows = [...nodes.values()].map((node) => ({
    name: node.name,
    version: read(node.root + "/package.json").version,
    manifest: node.manifestSha256,
    edges: node.edges.map((edge) => [edge.name, edge.root === null ? null : ids.get(edge.root)]),
  }));
  return { nodes: rows.length, sha256: digest(rows) };
};

export function evidence(root) {
  const suites = {};
  const shared = sdkNames.filter(
    (name) => !["@livestore/adapter-node", "@livestore/adapter-expo"].includes(name),
  );
  const names = fs.readdirSync(root + "/reports").sort();
  for (const name of names) {
    const report = read(root + "/reports/" + name);
    assert(
      report.success &&
        !report.snapshot.failure &&
        !report.numFailedTests &&
        !report.numFailedTestSuites,
    );
    // Ignore elapsed times and absolute paths. Bind every test identity and disposition.
    const tests = report.testResults
      .flatMap((f) =>
        f.assertionResults.map((t) => [
          path.relative(path.resolve(root), f.name),
          t.fullName,
          t.status,
        ]),
      )
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), "en"));
    assert.equal(tests.length, report.numTotalTests);
    assert(tests.every((t) => t[2] === "passed" || t[2] === "skipped"));
    suites[name] = {
      passed: tests.filter((t) => t[2] === "passed").length,
      skipped: tests.filter((t) => t[2] === "skipped").map((t) => t[1]),
      sha256: digest(tests),
    };
  }
  return {
    suites,
    shared: graph(root + "/assembly", shared),
    platform: graph(root + "/platform", sdkNames),
  };
}

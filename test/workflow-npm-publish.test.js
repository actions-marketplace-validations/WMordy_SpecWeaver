import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import test from "node:test";

import { parse } from "yaml";

// Static contract test for the npm trusted-publishing workflow. Runs offline:
// it only parses the checked-in YAML and asserts the OIDC-sensitive bits that
// must not drift. It deliberately checks semantics (parsed structure plus
// targeted substring checks) rather than whole-file formatting.
const WORKFLOW_URL = new URL("../.github/workflows/npm-publish.yml", import.meta.url);

function findStep(steps, predicate, label) {
  const index = steps.findIndex(predicate);
  assert.notEqual(index, -1, `expected a step for: ${label}`);
  return index;
}

const stepRun = (step) => (typeof step.run === "string" ? step.run : "");

test("npm-publish.yml keeps the trusted-publishing contract", () => {
  // --- File exists and has the OIDC-required filename -------------------
  assert.equal(basename(WORKFLOW_URL.pathname), "npm-publish.yml");
  const source = readFileSync(WORKFLOW_URL, "utf8");
  const workflow = parse(source);

  // --- Triggers: push on v* tags only, no manual dispatch --------------
  const on = workflow.on ?? workflow[true];
  assert.deepEqual(Object.keys(on), ["push"]);
  assert.deepEqual(on.push.tags, ["v*"]);
  assert.equal(on.push.branches, undefined);
  assert.equal(on.workflow_dispatch, undefined);
  assert.ok(!source.includes("workflow_dispatch"), "no workflow_dispatch trigger");
  assert.ok(!/^\s*pull_request:/m.test(source), "no pull_request trigger");

  // --- Least-privilege permissions, OIDC only --------------------------
  assert.deepEqual(workflow.permissions, {
    contents: "read",
    "id-token": "write",
  });
  assert.ok(!source.includes("secrets."), "must not reference secrets.*");
  assert.ok(!source.includes("NODE_AUTH_TOKEN"), "must not set NODE_AUTH_TOKEN");
  assert.ok(!/^\s*environment:/m.test(source), "must not declare an environment");
  assert.ok(!source.includes("--provenance"), "provenance is automatic; no flag");
  assert.ok(!/\bgh release\b/.test(source), "must not create a GitHub release");

  // --- Serialized publishes -------------------------------------------
  assert.deepEqual(workflow.concurrency, {
    group: "npm-publish",
    "cancel-in-progress": false,
  });

  // --- Two-job shape: guard must gate the publish job -----------------
  const guardSteps = workflow.jobs.guard.steps;
  const publishSteps = workflow.jobs.publish.steps;
  assert.deepEqual(workflow.jobs.publish.needs, "guard");
  assert.match(
    String(workflow.jobs.publish.if),
    /needs\.guard\.outputs\.publish/,
    "publish job is gated on the probe result",
  );

  // --- Tag guard runs first, before the registry probe ----------------
  const guardIndex = findStep(
    guardSteps,
    (s) => stepRun(s).includes("GITHUB_REF_NAME") && stepRun(s).includes("::error::") && stepRun(s).includes("package.json"),
    "tag/version guard",
  );
  assert.equal(guardIndex, 1, "guard is the first step after checkout");
  const probeIndex = findStep(guardSteps, (s) => stepRun(s).includes("npm view"), "already-published probe");
  assert.ok(guardIndex < probeIndex, "tag guard precedes the network probe");
  assert.ok(
    guardSteps.slice(0, guardIndex).every((s) => !stepRun(s).includes("npm ")),
    "no npm/network step precedes the guard",
  );

  // --- Already-published probe distinguishes 404 from other failures --
  const probeRun = stepRun(guardSteps[probeIndex]);
  assert.match(probeRun, /E404|404 Not Found/, "probe recognises an E404 for the exact version");
  assert.match(probeRun, /::notice::/, "already-published exits with a notice");
  assert.match(probeRun, /::error::/, "late/mis-ordered tag or other failure errors");
  assert.match(probeRun, /sort -V/, "probe compares versions numerically");
  assert.match(probeRun, /"\$\{PACKAGE\}@\$\{version\}"/, "probe quotes the exact version");

  // --- Node 24 + npm floor check before npm ci ------------------------
  const setupNode = publishSteps.find((s) => s.uses === "actions/setup-node@v4");
  assert.ok(setupNode, "uses actions/setup-node@v4");
  assert.equal(String(setupNode.with["node-version"]), "24");

  const installNpmIndex = findStep(
    publishSteps,
    (s) => stepRun(s).includes("npm install -g npm@^11.5.1"),
    "npm 11.5.1 install",
  );
  const floorIndex = findStep(
    publishSteps,
    (s) => stepRun(s).includes("npm --version") && stepRun(s).includes("sort -V") && stepRun(s).includes("11.5.1"),
    "npm version floor check",
  );
  assert.ok(installNpmIndex < floorIndex, "install npm before verifying the floor");
  assert.match(stepRun(publishSteps[floorIndex]), /::error::/, "floor check fails loudly below 11.5.1");

  // --- Publish sequence: ci -> k6 -> test -> build -> dry-run -> publish
  const ciIndex = findStep(publishSteps, (s) => stepRun(s).trim() === "npm ci", "npm ci");
  assert.ok(floorIndex < ciIndex, "npm floor is verified before npm ci");

  const steps = [
    ["k6", findStep(publishSteps, (s) => s.uses === "grafana/setup-k6-action@v1", "setup-k6-action")],
    ["test", findStep(publishSteps, (s) => stepRun(s).trim() === "npm test", "npm test")],
    ["build", findStep(publishSteps, (s) => stepRun(s).trim() === "npm run build", "npm run build")],
    ["dry-run", findStep(publishSteps, (s) => stepRun(s).includes("npm publish --dry-run"), "npm publish --dry-run")],
    ["publish", findStep(publishSteps, (s) => stepRun(s).trim() === "npm publish", "npm publish")],
  ];
  let previous = ciIndex;
  for (const [label, index] of steps) {
    assert.ok(index > previous, `${label} runs after the previous publish step`);
    previous = index;
  }

  // The real publish is bare `npm publish`: no flags, no token env.
  const publishStep = publishSteps[steps.at(-1)[1]];
  assert.equal(stepRun(publishStep).trim(), "npm publish");
  assert.equal(publishStep.env, undefined);

  // Dry run asserts name@version and public access.
  const dryRun = stepRun(publishSteps.find((s) => stepRun(s).includes("npm publish --dry-run")));
  assert.match(dryRun, /grep -qF "\$\{PACKAGE\}@\$\{version\}"/);
  assert.match(dryRun, /public access/);

  // --- Header runbook markers -----------------------------------------
  assert.ok(source.trimStart().startsWith("#"), "workflow starts with a header comment");
  const header = source.slice(0, source.search(/^name:/m));
  for (const marker of [
    /bootstrap/i,
    /npm login/i,
    /2FA/i,
    /WMordy/,
    /SpecWeaver/,
    /npm-publish\.yml/,
    /Trusted publishing/i,
  ]) {
    assert.match(header, marker, `header documents ${marker}`);
  }
  assert.match(header, /2[- ]day/i, "header documents the 2-day trusted-publisher expiry");
  assert.match(header, /direct `npm publish`|direct publish/i, "header documents the allowed action");
});

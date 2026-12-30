'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compare, example } = require('../docs/trials-model.js');

test('displays the measured preference despite its larger lock change', () => {
  const inputs = example();
  const report = compare(inputs);
  assert.equal(report.mode, 'RANKED');
  assert.equal(report.rows[0].number, 2);
  assert.equal(report.rows[0].cost.candidate, 0);
  assert.ok(report.rows[1].slots < report.rows[0].slots);
  assert.equal(report.rows[1].cost.added, 3);
  assert.deepEqual(report.rows[1].examples, ['src/cart.tsx:12:8']);
  assert.equal(report.rows[1].targets[0].from, '^5.8.0');
  assert.equal(report.rows[0].baseline, 0);
  const summary = compare([inputs[0]]);
  assert.equal(summary.rows[0].baseline, null);
  assert.equal(summary.rows[1].targets[0].from, null);
  assert.equal(summary.rows[0].number, 2);
});

test('missing checks never become a measured zero or a preferred option', () => {
  const model = compare(example('partial'));
  assert.equal(model.mode, 'INCOMPLETE');
  assert.equal(model.rows[1].cost, null);
  assert.equal(model.rows[1].next, true);
  assert.equal(model.rows.some(row => row.first), false);
  const [plan] = example();
  delete plan.attempts[1].typecheckCost;
  assert.throws(() => compare([plan]));
});

test('mixed baselines, toolchains and stale or duplicated inputs fail closed', () => {
  for (const change of [
    r => {r.review.sourceKey = '1'.repeat(32);},
    r => {r.review.toolHashes[0] = '2'.repeat(64);},
    r => {r.review.tsconfig = 'tsconfig.other.json';},
    r => {r.typecheckComparison.baselineDigest = '3'.repeat(64);},
    r => {r.trial.baselineLockSha256 = 'f'.repeat(64);},
  ]) {
    const data = example();
    change(data[2]);
    assert.throws(() => compare(data), /BASELINE/);
  }
  const [plan, a, b] = example();
  for (const set of [[plan, plan], [plan, a, a], [a, b], [plan, a, {...b, reviewDigest: 'f'.repeat(64)}]]) {
    assert.throws(() => compare(set));
  }
});

test('rejects inconsistent counters, forged preference, invalid scope and unexpected authority', () => {
  for (const change of [
    x => {x[0].attempts[0].typecheckCost.added = -1;},
    x => {x[0].preferredRequestDigest = x[0].attempts[0].requestDigest;},
    x => {x[0].applyAuthorized = true;},
    x => {x[1].typecheckComparison.unchanged = 8;},
    x => {x[1].compilation.exit = 0;},
    x => {x[0].attempts[0].request.scope[0].selector.name = '<img src=x>';},
    x => {x[0].attempts.push(...Array(9).fill(null));},
    x => {x[0].nested = JSON.parse('{"__proto__":{}}');},
  ]) {
    const set = example();
    change(set);
    assert.throws(() => compare(set));
  }
});

test('skips blocked options and hides raw fields, absolute paths and unknown keys', () => {
  const data = example();
  const [plan, detail] = data;
  plan.attempts.push({status:'BLOCKED_OR_UNPROVEN', requestDigest:'9'.repeat(64),
    request: plan.attempts[0].request, reason:'TRIAL_NPM_ERESOLVE'});
  detail.private = 'private label';
  detail.typecheckComparison.repairPlan[0].examples[0].file = '/private/path';
  const model = compare(data);
  assert.equal(model.rows[2].blocked, true);
  assert.equal(model.rows[2].slots, null);
  assert.doesNotMatch(JSON.stringify(model), /private/);
});

test('no reviewable options still show the blocked scope without a ranking', () => {
  const [plan] = example();
  Object.assign(plan, {status:'NO_REVIEWABLE_OPTION', preferredRequestDigest:null});
  Object.assign(plan.typecheckRanking, {status:'NO_REVIEWABLE_OPTION',measured:0});
  plan.attempts = [{...plan.attempts[0],status:'BLOCKED_OR_UNPROVEN', typecheckCost:undefined}];
  const report = compare([plan]);
  assert.equal(report.mode,'NO_REVIEWABLE_OPTION');
  assert.equal(report.rows[0].first,false);
});

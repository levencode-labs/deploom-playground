'use strict';
// This is a read-only projection of one replan. Never combine independent rankings.
(() => {
  function check(condition, message = 'INVALID') {
    if (!condition) throw new Error(message);
  }
  function bounded(value, depth = 0, budget = {left: 60000}) {
    check(depth <= 32 && --budget.left >= 0);
    if (!value || typeof value !== 'object') return;
    for (const key of Object.keys(value)) {
      check(!['__proto__', 'prototype', 'constructor'].includes(key));
      bounded(value[key], depth + 1, budget);
    }
  }
  const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
  const count = (n, limit = 10000) => Number.isSafeInteger(n) && n >= 0 && n <= limit;
  const metrics = ['candidate', 'added', 'affectedFiles', 'groups'];
  function cost(data) {
    check(metrics.every(key => count(data[key])) && data.added <= data.candidate &&
      Math.max(data.groups, data.affectedFiles) <= data.added && !!data.groups === !!data.added);
    return Object.fromEntries(metrics.map(key => [key, data[key]]));
  }
  function targets(attempt) {
    const scope = attempt.request.scope, names = new Set();
    check(Array.isArray(scope) && scope.length && scope.length <= 12);
    return scope.map(({selector, exactTarget}) => {
      const {owner, name, section} = selector;
      check(owner === '.' && ['dependencies', 'devDependencies', 'optionalDependencies'].includes(section));
      check(typeof name === 'string' && name.length <= 214 && !names.has(name) &&
        /^(?:@[a-z0-9_-][a-z0-9._-]*\/)?[a-z0-9_-][a-z0-9._-]*$/i.test(name));
      check(typeof exactTarget === 'string' && /^\d{1,15}\.\d{1,15}\.\d{1,15}$/.test(exactTarget));
      names.add(name);
      return {name, section, from:null, to:exactTarget};
    });
  }
  function locations(plan) {
    const result = [];
    check(Array.isArray(plan) && plan.length <= 12);
    for (const group of plan) {
      for (const loc of group.examples ?? []) {
        const path = loc.file;
        if (typeof path === 'string' && /^[\w@.-][\w@./ -]{0,239}$/.test(path) &&
            !path.split('/').some(part => ['', '.', '..', '.git'].includes(part)) &&
            count(loc.line, 1e7) && loc.line && count(loc.column, 1e7) && loc.column) {
          result.push([path, loc.line, loc.column].join(':'));
          if (result.length === 4) return result;
        }
      }
    }
    return result;
  }
  function attach(row, a, report, inventory) {
    const {review, trial, typecheckComparison:c} = report;
    check(row.cost && row.baseline === null && report.installation === 'OFFLINE_CI_PASSED' &&
      report.reviewDigest === a.reviewDigest && trial.inventoryDigest === inventory &&
      trial.candidateDigest === a.candidateDigest && review.candidateDigest === a.candidateDigest &&
      trial.changedSlots === row.slots && review.compareTypescript === true &&
      c.status === 'OBSERVED' && c.authority === 'ADVISORY_ONLY');
    const observed = cost(c);
    check(metrics.every(key => observed[key] === row.cost[key]) &&
      [c.baseline, c.unchanged, c.removed].every(n => count(n)) &&
      c.candidate === c.unchanged + c.added && c.baseline === c.unchanged + c.removed);
    const reason = c.candidate ? 'TRIAL_COMPILE_FAILED' : c.baseline ? 'TRIAL_BASELINE_COMPILE_FAILED' : null;
    check((report.reason ?? null) === reason && report.status === (reason ? 'STOPPED' : 'REQUESTED_CHECKS_PASSED'));
    for (const [run, errors] of [[report.baselineCompilation, c.baseline], [report.compilation, c.candidate]]) {
      check([0,1,2].includes(run.exit) && !!run.exit === !!errors &&
        count(run.emittedJavaScript, 1e7) && (run.exit || run.emittedJavaScript));
    }
    check(digest(c.baselineDigest) && digest(trial.baselineLockSha256) && digest(review.projectDigest) &&
      typeof review.sourceKey === 'string' && /^[a-f0-9]{32}$/.test(review.sourceKey) &&
      Array.isArray(review.toolHashes) && review.toolHashes.length === 2 && review.toolHashes.every(digest) &&
      typeof review.tsconfig === 'string' && review.tsconfig.length <= 1024 && review.tsconfig.endsWith('.json'));
    check(Array.isArray(review.changes) && review.changes.length <= 12);
    const seen = new Set();
    for (const change of review.changes) {
      const target = row.targets.find(t => t.name === change.name && t.section === change.section);
      check(target && !seen.has(change.name) && change.owner === '.' && change.toVersion === target.to);
      seen.add(change.name);
      if (typeof change.fromSpec === 'string' && /^[0-9xX~^.<>=*| -]{1,80}$/.test(change.fromSpec))
        target.from = change.fromSpec;
    }
    row.baseline = c.baseline;
    row.examples = locations(c.repairPlan);
    return JSON.stringify([c.baselineDigest, c.baseline, trial.baselineLockSha256,
      review.projectDigest, review.sourceKey, review.toolHashes, review.tsconfig]);
  }

  function compare(files) {
    check(Array.isArray(files) && files.length && files.length <= 9);
    for (const file of files) {
      bounded(file);
      check(file.schemaVersion === 1 && file.applyAuthorized === false &&
        file.executionReady === false && file.fullAcceptance === false);
    }
    check(files.filter(item => item.authority === 'ALTERNATIVES_ONLY').length === 1);
    const plan = files.find(item => item.authority === 'ALTERNATIVES_ONLY');
    check(plan && plan.installation === 'NOT_RUN' && digest(plan.inventoryDigest) &&
      Array.isArray(plan.attempts) && plan.attempts.length <= 8);
    const rank = plan.typecheckRanking, attempts = new Map(), reviews = new Set();
    check(rank.basis === 'CALLER_SUPPLIED_TRIALS');
    const rows = plan.attempts.map((a, i) => {
      check(digest(a.requestDigest) && !attempts.has(a.requestDigest));
      const blocked = a.status === 'BLOCKED_OR_UNPROVEN';
      const row = {number:i+1, targets:targets(a), slots:a.changedSlots ?? null, blocked,
        first:false, next:false, cost:null, baseline:null, examples:[]};
      attempts.set(a.requestDigest, {row, a});
      if (blocked) {
        check(a.typecheckCost === undefined && (row.slots === null || count(row.slots, 1e7)));
        return row;
      }
      check(a.status === 'REVIEW_REQUIRED' && digest(a.reviewDigest) && !reviews.has(a.reviewDigest) &&
        digest(a.candidateDigest) && count(row.slots, 1e7) && count(a.majorChanges, row.targets.length));
      reviews.add(a.reviewDigest);
      const changed = [a.changedTargets, a.additionalTargets];
      check(changed.every(list => Array.isArray(list) && list.every(name => row.targets.some(t => t.name === name))) &&
        new Set(changed.flat()).size === changed.flat().length);
      row.scope = [...changed.map(list => list.length), a.majorChanges, row.slots];
      if (a.typecheckCost !== undefined) row.cost = cost(a.typecheckCost);
      return row;
    });
    let baseline;
    for (const file of files) {
      if (file === plan) continue;
      check(file.authority === 'ISOLATED_CHECKS_ONLY');
      const match = attempts.get(file.trial.requestDigest);
      check(match);
      const key = attach(match.row, match.a, file, plan.inventoryDigest);
      check(!baseline || key === baseline, 'BASELINE');
      baseline = key;
    }
    const options = rows.filter(r => !r.blocked);
    const measured = options.filter(r => r.cost).length;
    const mode = !options.length ? 'NO_REVIEWABLE_OPTION' : measured === options.length ? 'RANKED' : 'INCOMPLETE';
    check(plan.status === (options.length ? 'REVIEW_REQUIRED' : mode) && rank.status === mode && rank.measured === measured);
    // Match the stable two-stage sort in workspace_replan and typecheck_comparison.
    const score = r => mode === 'RANKED' ? [...metrics.map(k => r.cost[k]), ...r.scope] : r.scope;
    options.sort((a,b) => {
      const x = score(a), y = score(b);
      return x.reduce((delta, n, i) => delta || n - y[i], 0);
    });
    const next = options.find(r => !r.cost);
    const request = row => row ? plan.attempts[row.number - 1].requestDigest : null;
    check(rank.nextReview === request(next) && plan.preferredRequestDigest === request(options[0]));
    if (next) next.next = true;
    if (mode === 'RANKED') options[0].first = true;
    return {mode, rows:[...options, ...rows.filter(r => r.blocked)], measured, total:options.length, details:files.length-1};
  }

  // Synthetic display fixtures. The digest-shaped identifiers are placeholders.
  function example(kind) {
    const partial = kind === 'partial', id = c => c.repeat(64);
    const flags = {schemaVersion:1, applyAuthorized:false, executionReady:false, fullAcceptance:false};
    const selector = {owner:'.', name:'typescript', section:'devDependencies'};
    const attempts = ['6.0.3','5.9.3'].map((exactTarget,i) => ({
      status:'REVIEW_REQUIRED', request:{scope:[{selector:{...selector},exactTarget}]},
      requestDigest:id(i?'b':'a'), reviewDigest:id(i?'d':'c'), candidateDigest:id(i?'e':'f'),
      changedTargets:i?['typescript']:[], additionalTargets:[], majorChanges:i?0:1, changedSlots:i?5:2,
      typecheckCost:i?{candidate:0,added:0,affectedFiles:0,groups:0}:{candidate:3,added:3,affectedFiles:2,groups:1}
    }));
    if (partial) delete attempts[1].typecheckCost;
    const plan = {...flags, authority:'ALTERNATIVES_ONLY', installation:'NOT_RUN', status:'REVIEW_REQUIRED',
      inventoryDigest:id('0'), attempts, preferredRequestDigest:id(partial?'a':'b'),
      typecheckRanking:{basis:'CALLER_SUPPLIED_TRIALS', status:partial?'INCOMPLETE':'RANKED',
        measured:partial?1:2, nextReview:partial?id('b'):null}};
    return [plan, ...attempts.filter(a => a.typecheckCost).map((a,i) => ({
      ...flags, authority:'ISOLATED_CHECKS_ONLY', installation:'OFFLINE_CI_PASSED',
      status:i?'REQUESTED_CHECKS_PASSED':'STOPPED', reason:i?null:'TRIAL_COMPILE_FAILED', reviewDigest:a.reviewDigest,
      trial:{inventoryDigest:plan.inventoryDigest, requestDigest:a.requestDigest, candidateDigest:a.candidateDigest,
        baselineLockSha256:id('4'), changedSlots:a.changedSlots},
      review:{compareTypescript:true, sourceKey:'0'.repeat(32), toolHashes:[id('5'),id('6')], projectDigest:id('7'),
        candidateDigest:a.candidateDigest, tsconfig:'tsconfig.json',
        changes:[{...selector,fromSpec:'^5.8.0',toVersion:a.request.scope[0].exactTarget}]},
      baselineCompilation:{exit:0,emittedJavaScript:1}, compilation:{exit:i?0:2,emittedJavaScript:i?1:0},
      typecheckComparison:{...a.typecheckCost, status:'OBSERVED', authority:'ADVISORY_ONLY', baselineDigest:id('8'),
        baseline:0, removed:0, unchanged:0, repairPlan:i?[]:[{examples:[{file:'src/cart.tsx',line:12,column:8}]}]}
    }))];
  }
  const api = {compare, example};
  if (typeof module !== 'undefined') module.exports = api;
  else window.Trials = api;
})();

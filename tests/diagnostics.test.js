'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../docs/diagnostics-model.js');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/diagnostics/source-contract.json'), 'utf8'));
const reports = fixture.reports;
const read = value => model.parse(JSON.stringify(value));

test('preserves local comparison without promoting the publisher or copying private fields', () => {
  const sample = structuredClone(Object.values(reports)[0]);
  sample.knowledgeStates = {published:{status:'NOT_CHECKED'}, comparison:{
    referenceRevision:108, status:'BEHIND', typedReader:'READER_UPGRADE_REQUIRED', revisionGap:16, privatePath:'secret',
  }};
  const result = read(sample);
  assert.deepEqual(result.comparison, {referenceRevision:108, status:'BEHIND',
    typedReader:'READER_UPGRADE_REQUIRED', revisionGap:16});
  assert.equal(result.knowledgeStates.published.status, 'NOT_CHECKED');
  delete sample.knowledgeStates.comparison;
  assert.deepEqual(read(sample).comparison, {});
});
const source = (report, name = 'knowledgeV2') => report.sources.find(row => row.name === name);

test('all source-generated report verdicts and actions survive the display projection unchanged', () => {
  assert.equal(fixture.scope, 'CONTRACT_TEST_FIXTURE');
  for (const [name, original] of Object.entries(reports)) {
    const displayed = read(original);
    assert.equal(displayed.status, original.status, name);
    assert.equal(displayed.ok, original.ok, name);
    assert.deepEqual(displayed.nextActions, original.nextActions, name);
    for (const row of displayed.sources) {
      assert.equal(row.status, original.sources[row.name].status, name);
      assert.equal(row.reason, original.sources[row.name].reason, name);
      assert.deepEqual(row.dimensions, original.sources[row.name].dimensions ?? null, name);
      assert.deepEqual(row.diagnosis, original.sources[row.name].diagnosis ?? {}, name);
      assert.deepEqual(row.coverage, original.sources[row.name].coverage ?? null, name);
      for (const key of ['issuedAt', 'expiresAt', 'publishedAt', 'checkedAt']) {
        assert.equal(row[key], original.sources[row.name][key], name + '/' + key);
      }
    }
  }
});

test('reported window times and coverage remain exact for a generic knowledgeV4 source', () => {
  // This renames a display source, not a claim that the v4 backend was executed.
  const report = structuredClone(reports.signed_fresh);
  report.sources.knowledgeV4 = report.sources.knowledgeV2;
  delete report.sources.knowledgeV2;
  const row = source(read(report), 'knowledgeV4');
  assert.equal(row.issuedAt, report.sources.knowledgeV4.issuedAt);
  assert.equal(row.expiresAt, report.sources.knowledgeV4.expiresAt);
  assert.deepEqual(row.coverage, report.sources.knowledgeV4.coverage);
  assert.equal(row.coverage.nativePlatformCoverage, 'NOT_INFERRED');
  assert.equal(row.coverage.browserCoverage, 'NOT_INFERRED');
  const original = read(reports.legacy);
  assert.equal(source(original, 'osv').issuedAt, undefined);
  assert.equal(source(original, 'osv').coverage, null);
});

test('source time and coverage projection accepts only bounded display field types', () => {
  for (const [field, value] of [['issuedAt', true], ['expiresAt', {}], ['checkedAt', 8640000000001],
    ['coverage', {packages:-1}], ['coverage', {declaredManagers:[{}]}],
    ['coverage', {evidenceLevels:{reviewed:'many'}}], ['coverage', {browserCoverage:['all']}],
    ['coverage', {declaredManagers:Array(33).fill('npm')}], ['coverage', {nativePlatformCoverage:true}]]) {
    const report = structuredClone(reports.healthy);
    report.sources.knowledgeV2[field] = value;
    assert.throws(() => read(report), /REPORT_(SOURCE_TIME|COVERAGE)_INVALID/);
  }
});

test('signature, expiry and incomplete data remain independent without inferred trust', () => {
  const expired = source(read(reports.signed_expired));
  assert.equal(expired.status, 'UNKNOWN');
  assert.deepEqual(expired.dimensions, {signature:'VERIFIED', signatureScope:'SIGNED_INDEX', publicationSignature:'VERIFIED',
    freshness:'EXPIRED', completeness:'COMPLETE', scope:'ADVISORY_ONLY', matching:'NOT_REQUESTED'});
  const corrupt = source(read(reports.corrupt_shard));
  assert.equal(corrupt.diagnosis.code, 'INTEGRITY_REJECTED');
  assert.equal(corrupt.dimensions.signature, 'VERIFIED');
  assert.equal(corrupt.dimensions.freshness, 'FRESH');
  assert.equal(corrupt.dimensions.completeness, 'INCOMPLETE');
  const missing = source(read(reports.missing_index));
  assert.equal(missing.dimensions.signature, 'NOT_OBSERVED');
  assert.equal(missing.dimensions.freshness, 'FRESH');
  assert.equal(missing.dimensions.completeness, 'NOT_CHECKED');
  assert.equal(source(read(reports.bad_signature)).diagnosis.code, 'INVALID_SIGNATURE');
  const boundTamper = source(read(reports.bounded_signature_tamper));
  assert.equal(boundTamper.reason, 'KNOWLEDGE_BOUNDED_INDEX_UNAVAILABLE');
  assert.equal(boundTamper.diagnosis.code, 'INVALID_SIGNATURE');
  assert.equal(boundTamper.dimensions.signature, 'INVALID');
  assert.equal(boundTamper.dimensions.publicationSignature, 'VERIFIED');
});

test('verified no-match, missing index and unsupported scope keep different query outcomes', () => {
  assert.equal(read(reports.no_match).knowledgeQuery.diagnosis.code, 'VERIFIED_NO_MATCH');
  assert.notEqual(read(reports.missing_index).knowledgeQuery.diagnosis.code, 'VERIFIED_NO_MATCH');
  assert.equal(read(reports.unsupported_scope).knowledgeQuery.diagnosis.code, 'UNSUPPORTED_SCOPE');
  assert.equal(read(reports.signed_fresh).knowledgeQuery.diagnosis.code, 'MATCH_FOUND');
});

test('failed refresh history does not replace ready local data or rewrite observed HTTP codes', () => {
  const report = structuredClone(reports.transport_history);
  report.sources.knowledgeV2.lastRefresh.observations.total = 244;
  const ready = source(read(report));
  assert.equal(ready.lastRefresh.observations.total, 244);
  assert.equal(ready.status, 'READY');
  assert.equal(ready.lastRefresh.status, 'UNKNOWN');
  assert.deepEqual(ready.lastRefresh.observations.events.map(event => event.httpStatus), [200, 304]);
  assert.equal(ready.lastRefresh.observations.failure.httpStatus, 503);
  const unknown = source(read(reports.transport_history), 'knowledgeV1');
  assert.equal(unknown.lastRefresh.observations.failure.mechanism, 'UNCLASSIFIED');
});

test('legacy v1 reports and unavailable-runtime reports stay readable without inventing fields', () => {
  const legacy = read(reports.legacy);
  assert.equal(legacy.diagnosticVersion, undefined);
  assert.equal(source(legacy).dimensions, null);
  assert.deepEqual(legacy.runtime.skill, {});
  const unavailable = {schemaVersion:1,kind:'installed-state',authority:'DIAGNOSTIC_ONLY',readOnly:true,
    status:'UNKNOWN',runtime:{status:'RUNTIME_DIAGNOSTIC_UNSUPPORTED'},sources:{},nextActions:[]};
  assert.equal(read(unavailable).runtime.status, 'RUNTIME_DIAGNOSTIC_UNSUPPORTED');
  assert.deepEqual(read(unavailable).sources, []);
});

test('only display fields are retained; private paths, raw URLs and arbitrary payloads are omitted', () => {
  const report = structuredClone(reports.healthy);
  report.runtime.pythonExecutable = '/private/path-canary/python';
  report.runtime.packageDirectory = '/private/path-canary/project';
  report.runtime.installOrigin.url = 'https://private.example.invalid/path-canary?token=secret';
  report.sources.knowledgeV2.url = 'https://private.example.invalid/path-canary';
  report.sources.knowledgeV2.projectContents = 'path-canary';
  assert.ok(!JSON.stringify(read(report)).includes('path-canary'));
});

test('unknown future reports and malformed source structures fail closed as input errors', () => {
  for (const patch of [{schemaVersion:2},{diagnosticVersion:2},{kind:'upgrade-plan'},
    {readOnly:false},{authority:'INSTALL_PROOF'},{sources:[]},{runtime:null}]) {
    assert.throws(() => read({...reports.healthy,...patch}), /^Error: REPORT_/);
  }
  assert.throws(() => read({...reports.healthy,sources:{osv:{}}}), /REPORT_SOURCE_INVALID/);
  assert.throws(() => model.parse('{'), /REPORT_INVALID_JSON/);
});

test('byte, depth, observation and prototype limits reject hostile imports before rendering', () => {
  assert.throws(() => read({...reports.healthy,extra:'😀'.repeat(33000)}), /REPORT_TOO_LARGE/);
  let deep = {}; for (let i=0;i<20;i++) deep={child:deep};
  assert.throws(() => read({...reports.healthy,extra:deep}), /REPORT_COMPLEXITY_LIMIT/);
  const hostile = JSON.stringify(reports.healthy).replace('"sources":{', '"sources":{"__proto__":{"polluted":true},');
  assert.throws(() => model.parse(hostile), /REPORT_UNSAFE_KEY/);
  assert.equal({}.polluted, undefined);
  const report = structuredClone(reports.transport_history);
  report.sources.knowledgeV2.lastRefresh.observations.events = Array.from({length:9},()=>({httpStatus:200}));
  assert.throws(() => read(report), /REPORT_OBSERVATION_LIMIT/);
});

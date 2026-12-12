'use strict';
(() => {
  const MAX_BYTES = 131072;
  const axes = ['signature', 'signatureScope', 'publicationSignature', 'freshness', 'completeness', 'scope', 'matching'];
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const fail = code => { throw Object.assign(new Error(code), { code }); };

  function bounded(value, depth = 0, budget = { left: 4096 }) {
    if (--budget.left < 0 || depth > 16) fail('REPORT_COMPLEXITY_LIMIT');
    if (typeof value === 'string' && value.length > 16384) fail('REPORT_FIELD_TOO_LONG');
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key)) fail('REPORT_UNSAFE_KEY');
        bounded(child, depth + 1, budget);
      }
    }
  }

  function fields(value, names) {
    if (!object(value)) return {};
    const result = {};
    for (const name of names) {
      const item = value[name];
      if (item === null || ['string', 'boolean'].includes(typeof item) ||
          (typeof item === 'number' && Number.isFinite(item))) result[name] = item;
    }
    return result;
  }

  function diagnosis(value) {
    return fields(value, ['code', 'explanation', 'nextAction']);
  }

  function observation(value) {
    if (!object(value)) return null;
    if (value.events !== undefined && (!Array.isArray(value.events) || value.events.length > 8)) fail('REPORT_OBSERVATION_LIMIT');
    const names = ['resourceSha256', 'httpStatus', 'category', 'mechanism'];
    return {
      ...fields(value, ['authority', 'truncated', 'total']),
      events: (value.events || []).map(event => fields(event, names)),
      failure: object(value.failure) ? fields(value.failure, names) : null,
    };
  }

  function sourceTimes(value) {
    const result = {};
    for (const name of ['issuedAt', 'expiresAt', 'publishedAt', 'checkedAt']) {
      const time = value[name];
      if (time === undefined) continue;
      if (time === null || (typeof time === 'string' && time.length <= 128) ||
          (Number.isSafeInteger(time) && Math.abs(time) <= 8640000000000)) result[name] = time;
      else fail('REPORT_SOURCE_TIME_INVALID');
    }
    return result;
  }

  function coverage(value) {
    if (value === undefined || value === null) return null;
    if (!object(value)) fail('REPORT_COVERAGE_INVALID');
    const result = {};
    if (value.packages !== undefined) {
      if (!Number.isSafeInteger(value.packages) || value.packages < 0) fail('REPORT_COVERAGE_INVALID');
      result.packages = value.packages;
    }
    if (value.declaredManagers !== undefined) {
      if (!Array.isArray(value.declaredManagers) || value.declaredManagers.length > 32 ||
          !value.declaredManagers.every(item => typeof item === 'string' && item.length <= 80)) fail('REPORT_COVERAGE_INVALID');
      result.declaredManagers = [...value.declaredManagers];
    }
    if (value.evidenceLevels !== undefined) {
      if (!object(value.evidenceLevels) || Object.keys(value.evidenceLevels).length > 32) fail('REPORT_COVERAGE_INVALID');
      result.evidenceLevels = {};
      for (const [level, count] of Object.entries(value.evidenceLevels)) {
        if (level.length > 80 || !Number.isSafeInteger(count) || count < 0) fail('REPORT_COVERAGE_INVALID');
        result.evidenceLevels[level] = count;
      }
    }
    for (const name of ['recipientVerification', 'nativePlatformCoverage', 'browserCoverage']) {
      if (value[name] === undefined) continue;
      if (typeof value[name] !== 'string' || value[name].length > 128) fail('REPORT_COVERAGE_INVALID');
      result[name] = value[name];
    }
    return result;
  }

  function source(name, value) {
    if (!object(value) || typeof value.status !== 'string') fail('REPORT_SOURCE_INVALID');
    const refresh = object(value.lastRefresh) ? value.lastRefresh : null;
    return {
      name,
      ...fields(value, ['status', 'reason', 'revision', 'edition', 'records', 'packages',
        'sha256', 'indexSha256', 'completeness', 'freshness', 'signatureVerified',
        'signatureStatus', 'signatureDomain', 'scope', 'authority', 'optional']),
      ...sourceTimes(value),
      coverage: coverage(value.coverage),
      dimensions: object(value.dimensions) ? fields(value.dimensions, axes) : null,
      diagnosis: diagnosis(value.diagnosis),
      lastRefresh: refresh ? {
        ...fields(refresh, ['status', 'reason', 'attemptedAt', 'explanation', 'nextAction']),
        observations: observation(refresh.observations),
      } : null,
    };
  }

  function parse(raw) {
    if (typeof raw !== 'string') fail('REPORT_INVALID_JSON');
    if (new TextEncoder().encode(raw).byteLength > MAX_BYTES) fail('REPORT_TOO_LARGE');
    let report;
    try { report = JSON.parse(raw); } catch { fail('REPORT_INVALID_JSON'); }
    bounded(report);
    if (!object(report) || report.schemaVersion !== 1 ||
        (report.diagnosticVersion !== undefined && report.diagnosticVersion !== 1)) fail('REPORT_VERSION_UNSUPPORTED');
    if (report.kind !== 'installed-state' || report.authority !== 'DIAGNOSTIC_ONLY' || report.readOnly !== true ||
        typeof report.status !== 'string' || !object(report.runtime) || !object(report.sources)) fail('REPORT_INVALID_SHAPE');
    if (Object.keys(report.sources).length > 16 ||
        (report.nextActions !== undefined && (!Array.isArray(report.nextActions) || report.nextActions.length > 64))) fail('REPORT_COMPLEXITY_LIMIT');
    const runtime = report.runtime;
    const query = report.knowledgeQuery;
    // This is a display projection, not a verifier. Do not infer dimensions,
    // replace statuses, or turn a local file into publisher/current evidence.
    return {
      ...fields(report, ['schemaVersion', 'diagnosticVersion', 'status', 'ok', 'authority',
        'readOnly', 'requiresProjectVerification', 'projectCheck']),
      cli: fields(report.cli, ['version', 'source']),
      runtime: {
        ...fields(runtime, ['status', 'loadingSource', 'mcpVersion', 'distributionVersion',
          'pythonVersion', 'coreVersion', 'coreProductVersion', 'coreRevision', 'coreIntegrity',
          'coreInventorySha256', 'corePinAuthority', 'installedWheel']),
        reasons: Array.isArray(runtime.reasons) ? runtime.reasons.filter(item => typeof item === 'string').slice(0, 32) : [],
        installOrigin: fields(runtime.installOrigin, ['kind', 'assurance', 'publication', 'archiveSha256', 'version', 'revision']),
        sourceIdentity: fields(runtime.sourceIdentity, ['revision', 'manifestSha256', 'archiveSha256', 'assurance', 'publication']),
        skill: fields(runtime.skill, ['status', 'contractVersion', 'bundleSha256', 'manifestSha256', 'verifiedFiles', 'loadedByClient']),
        expectedPins: fields(runtime.expectedPins, ['mcp', 'core', 'wheel']),
      },
      sources: Object.entries(report.sources).map(([name, value]) => source(name, value)),
      knowledgeStates: Object.fromEntries(['local', 'prepared', 'published'].map(name =>
        [name, fields(report.knowledgeStates?.[name], ['status', 'reason', 'schema'])])),
      comparison: fields(report.knowledgeStates?.comparison,
        ['referenceRevision', 'status', 'typedReader', 'revisionGap']),
      selectedKnowledgeSnapshot: fields(report.selectedKnowledgeSnapshot, ['schema', 'revision', 'edition', 'status', 'sha256']),
      knowledgePolicy: fields(report.knowledgePolicy, ['cachedKnowledgeEnabled', 'mirrorOnly', 'privateSnapshot']),
      knowledgeQuery: object(query) ? {
        ...fields(query, ['status', 'snapshotSchema', 'snapshotSha256', 'matchingCount', 'authority', 'requiresProjectVerification']),
        diagnosis: diagnosis(query.diagnosis),
      } : null,
      nextActions: (report.nextActions || []).filter(object).map(item => fields(item, ['code', 'source', 'reason', 'action'])),
    };
  }

  const model = Object.freeze({ MAX_BYTES, axes: Object.freeze(axes), parse });
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else window.LabDiagnostics = model;
})();

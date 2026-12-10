"""Generate viewer contract cases from MCP diagnostic test fixtures, offline.

This is synthetic contract evidence, never an installed-runtime acceptance.
Run with the selected MCP source and test directories on PYTHONPATH.
"""
from contextlib import closing
import copy
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from unittest.mock import patch
from urllib.error import HTTPError

from deploom_mcp import cache_status, installed_diagnostics as installed, refresh_history
from deploom_mcp import shared_records_v2 as v2, source_diagnostics
import test_installed_diagnostics as ordinary
import test_knowledge_freshness as lifetime
import test_source_diagnostics as scoped


runtime = {
    'status': 'READY', 'loadingSource': 'INSTALLED_WHEEL', 'mcpVersion': '0.2.35',
    'coreVersion': '0.1.23', 'coreRevision': 'a' * 40, 'reasons': [],
    'coreIntegrity': 'MATCHES_RELEASE_INVENTORY', 'installedWheel': True,
    'pythonVersion': '3.12.16',
    'installOrigin': {'kind': 'LOCAL_WHEEL', 'assurance': 'INSTALLER_METADATA_ONLY', 'publication': 'NOT_CHECKED'},
    'sourceIdentity': {'revision': None, 'manifestSha256': 'b' * 64,
                       'assurance': 'CONTRACT_TEST_FIXTURE', 'publication': 'NOT_CHECKED'},
    'skill': {'status': 'NOT_OBSERVED', 'loadedByClient': 'NOT_OBSERVED'},
}
reports = {}
case = ordinary.InstalledStateTests()
case.setUp()
try:
    case.runtime = copy.deepcopy(runtime)
    case.prepare()
    reports['healthy'] = case.report(cli_version='0.2.32')
    with source_diagnostics.capture() as observations:
        source_diagnostics.observe('https://fixture.example.invalid/edition', http_status=200)
        source_diagnostics.observe('https://fixture.example.invalid/index', http_status=304)
        source_diagnostics.record_failure(HTTPError('https://fixture.example.invalid/shard', 503, 'fixture failure', {}, None))
    history = {name: {'status': 'READY'} for name in refresh_history.SOURCES}
    history['knowledgeV2'] = {'status': 'UNKNOWN', 'reason': 'KNOWLEDGE_REFRESH_FAILED', 'observations': observations}
    history['knowledgeV1'] = {'status': 'UNKNOWN', 'reason': 'KNOWLEDGE_REFRESH_FAILED',
        'observations': {'events': [], 'failure': source_diagnostics.failure(ValueError('unknown fixture failure'))}}
    assert refresh_history.record(case.osv_dir, {'sources': history}, case.records_dir)
    reports['transport_history'] = case.report(cli_version='0.2.32')
    with closing(sqlite3.connect(case.records_dir / v2.DB)) as db, db:
        db.execute('UPDATE edition SET sig=?', (b'\0' * 64,))
    reports['bad_signature'] = case.report(cli_version='0.2.32')
finally:
    case.doCleanups()


def signed(name, mutate=None, *, query=None, private=False):
    case = scoped.SourceDistinctionTests()
    case.setUp()
    try:
        if mutate:
            mutate(case)
        with patch.object(installed, '_runtime', return_value=copy.deepcopy(runtime)), \
             patch('socket.socket', side_effect=AssertionError('unexpected network')):
            if private:
                import os
                with patch.dict(os.environ, {'DEPLOOM_MCP_PRIVATE_SCOPES': '@private'}):
                    result = installed.get_installed_state(records_root=case.root, knowledge_query=query)
            else:
                result = installed.get_installed_state(records_root=case.root, knowledge_query=query)
        reports[name] = result
    finally:
        case.doCleanups()


def mutate_db(statement, parameters=()):
    def update(case):
        with closing(sqlite3.connect(case.root / v2.DB)) as db, db:
            db.execute(statement, parameters)
    return update


signed('signed_fresh', query=lifetime.QUERY)
signed('signed_expired', lambda case: setattr(case.clock, 'return_value', lifetime.NOW + lifetime.life.AGE))
signed('corrupt_shard', mutate_db('UPDATE shard SET data=?', (b'{}',)))
signed('missing_index', mutate_db('DELETE FROM edition'), query=lifetime.QUERY)
signed('bounded_signature_tamper', mutate_db('UPDATE edition SET sig=?', (b'\0' * 64,)))
signed('no_match', query={**lifetime.QUERY, 'from_version': '10.0.0', 'to_version': '10.0.1'})
signed('unsupported_scope', query={**lifetime.QUERY, 'package': '@private/project-canary'}, private=True)
legacy = copy.deepcopy(reports['healthy'])
legacy.pop('diagnosticVersion', None)
for source in legacy['sources'].values():
    source.pop('dimensions', None)
    source.pop('diagnosis', None)
for field in ('skill', 'sourceIdentity', 'installOrigin'):
    legacy['runtime'].pop(field, None)
reports['legacy'] = legacy

for report in reports.values():
    assert len(json.dumps(report).encode()) < 131072
    assert not any(key in report['runtime'] for key in ('pythonExecutable', 'packageDirectory', 'coreDirectory'))
    assert 'project-canary' not in json.dumps(report)
sources = [Path(installed.__file__), Path(source_diagnostics.__file__), Path(cache_status.__file__),
           Path(refresh_history.__file__), Path(v2.__file__),
           Path(ordinary.__file__), Path(scoped.__file__), Path(lifetime.__file__)]
source_root = Path(installed.__file__).resolve().parents[2]
revision = subprocess.check_output(['git', '-C', str(source_root), 'rev-parse', 'HEAD'], text=True).strip()
source_diff = subprocess.check_output(['git', '-C', str(source_root), 'diff', 'HEAD', '--', 'src', 'tests'])
output = Path(sys.argv[1])
output.parent.mkdir(parents=True, exist_ok=True)
output.write_text(json.dumps({
    'scope': 'CONTRACT_TEST_FIXTURE',
    'runtime': 'Explicit synthetic runtime stub; source cache and diagnostic functions executed offline.',
    'legacy': 'Derived by removing additive v1 diagnostic fields from the healthy contract report.',
    'sourceRevision': revision,
    'sourceTrackedDiffSha256': hashlib.sha256(source_diff).hexdigest(),
    'sourceSha256': {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in sources},
    'reports': reports,
}, ensure_ascii=False, indent=2) + '\n')
print(f'Generated {len(reports)} source-derived contract reports')

# P2-C diagnostic viewer source validation

## Scope and implementation

Baseline: `bed0f5faed716f5db14427c687e41b4e1ea93726`.
Implementation receipt: [receipt.json](receipt.json). This record covers a source
change. Native CI, integration and public deployment have separate receipts.

The new `diagnostics.html` accepts local installed-state schema 1 exports up to
128 KiB. It preserves the runtime's original status, reason, diagnosis and next
actions. Signature validity, what the signature covers, the signed publication
window, freshness, completeness, scope and matching remain independent fields.
The current local source and the last refresh attempt are shown separately,
including recorded HTTP 200/304 and typed failure mechanisms. Runtime/Core/Skill
identity is displayed with its recorded assurance and publication limits.

Import uses the File API. The page has no request based on the imported document,
no report persistence, no report links, no HTML evaluation and no private runtime
path fields. Bounded parsing rejects oversized, overly deep, prototype-bearing,
malformed and unsupported-version input. Rejected imports clear an earlier
verdict. Older schema 1 exports remain readable without invented dimensions.
Navigation and labels support English and Russian; explanations retain the
exporting runtime's language. Refresh remains an explicit terminal command.

## Source-derived parity fixtures

`tests/fixtures/diagnostics/source-contract.json` contains 11 reports executed
through the MCP diagnostic/cache implementation and its fixture helpers. Each is
explicitly **CONTRACT_TEST_FIXTURE** with a synthetic runtime identity. These are
not records of an installed package or successful application verification.
The envelope records the MCP source revision, tracked diff digest and relevant
source/test hashes. Regeneration is offline through
`tools/build_diagnostic_contract_fixture.py` with the selected MCP `src` and
`tests` directories on `PYTHONPATH`.

Cases cover healthy, ordinary invalid signature, signed fresh/expired data,
corrupt shard, missing bounded index with retained publication history, invalid
bounded-index signature, verified no-match, unsupported private scope, failed
refresh with still-ready local data, and legacy schema 1. Private query names and
runtime paths are absent from the reports.

The initial test failure is retained in `diagnostics-first-failure.tap`. It exposed
that the bounded-index invalid-signature case originally retained only an
integrity refusal. The coordinated MCP change now keeps the anti-fallback reason
and explicitly reports an invalid index signature alongside the verified
publication-window signature. Both source and viewer fixtures were regenerated;
the viewer does not derive this distinction itself.

## Validation and original failures

`node --test tests/*.test.js`: **115 passed, 0 failed, 0 skipped**, Node 24.22.3.
The source fixture generator ran with Python 3.12.16; relevant package versions
and exact source/file digests are in the receipt. JavaScript syntax and
`git diff --check` passed.

The new `tests/diagnostics.cjs` runs in the existing Linux and Windows browser
matrix, which retains its pinned Playwright 1.65.1 and browser installation. It
checks all fixture verdicts, independent fields, refresh HTTP history, absence of
requests/storage on import, text-only rendering, private-field omission,
rejection/clear behavior, EN/RU, mobile layout and navigation.

**No local browser acceptance is claimed.** The pinned browser download returned
HTTP 403. A separate local development launch of the cached Chromium 139.0.7258.5
failed at `socket()` with `Operation not permitted`; the process was stopped.
The original outputs, exact hashes and installed Playwright lock are retained.
No browser flag or gate was changed to bypass the environment restriction. The
native CI matrix remains required before integration.

`evidence-manifest.json` binds each evidence file by byte count and SHA-256.
The original command outputs with control/terminal characters are retained in
JSON envelopes with their original byte hashes.

## По-русски

Экран читает локальный JSON диагностики и показывает исходные выводы MCP.
Подпись индекса, подпись срока публикации, актуальность, полнота, охват и
совпадения не заменяют друг друга. История неуспешного обновления не отменяет
успешную текущую локальную проверку. Импорт не обращается к сети, не сохраняет
отчёт и не выполняет его HTML или ссылки. Статусы доверия браузером не
пересчитываются. Старые отчёты остаются читаемыми.

Проверены 115 Node-тестов; 11 отчётов получены из исходных диагностических
функций с явно синтетической идентичностью runtime. Браузерный сценарий добавлен
в исходную Linux/Windows CI. Локальный запуск браузера заблокирован окружением,
отказы сохранены; успешная native-проверка и публикация сайта этим документом
не утверждаются.

## Independent-review follow-up

The review identified that the initial viewer omitted source timestamps and
reported coverage. The follow-up preserves `issuedAt`, `expiresAt`, `publishedAt`
and `checkedAt`, displaying numeric epoch seconds alongside their UTC formatting.
It also projects bounded package counts, declared managers, evidence-level
counts, recipient verification, native-platform coverage and browser coverage.
`NOT_INFERRED` remains the runtime's original value; the viewer derives no
platform/browser support. Missing fields remain explicitly unrecorded.

Parity assertions cover those source-generated values, malformed field types and
bounds. A separate generic-source-name check uses `knowledgeV4` without claiming
that it executes a v4 verifier. The browser scenario covers these fields too.
The follow-up Node suite passed **117 tests, 0 failures, 0 skipped**; see
`review-followup-node.tap` and `review-followup.json` for exact file identities.

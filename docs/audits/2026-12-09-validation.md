# Playground repeat audit — 2026-12-09

## Scope and baseline

Reviewed `levencode-labs/deploom-playground` at
`dadc2c9d9f69e0e8ec65bb924f84ea5bc4534bb9`, including lockfile identity,
peer planning, registry routing, local and worker OSV readers, severity parsing,
pagination, and the original Linux/Windows regression workflow.
This report concerns DepLoom only.

The original main regression run [46617724677](https://github.com/levencode-labs/deploom-playground/actions/runs/46617724677)
passed. The scheduled OSV run [48112008402](https://github.com/levencode-labs/deploom-playground/actions/runs/48112008402)
also passed. These historical results do not substitute for testing the changes below.

## Confirmed defects and corrections

### P2 — Invalid CVSS 3 vectors received authoritative numeric scores

The parser built a metric map with `Object.fromEntries`, silently accepting
duplicate metrics, unrecognized metrics, malformed optional values, and trailing
separators. Appending `/AV:P` to a valid critical vector produced a misleading
6.8 score. Invalid optional metrics still produced 9.8.

The reader now validates the complete vector before computing the base score:
every base metric must appear exactly once, every provided value must belong to
its metric, and unknown or repeated metrics are rejected. Valid reordered vectors
and valid temporal/environmental metrics remain accepted. The adapter continues
to compute the CVSS 3 **base** score. An independently supplied severity label
remains usable when the vector is invalid.

Reference: [FIRST CVSS 3.1 specification, section 6](https://www.first.org/cvss/v3.1/specification-document#Vector-String).
The new negative regression failed on the original code and passes with the fix.

### P2 — Snapshot metadata could extend the documented seven-day lifetime

The hosted OSV reader required expiry to follow publication, but did not enforce
the builder's seven-day maximum. A snapshot with an old publication date and an
arbitrarily distant expiry could still be treated as fresh.

Validation now rejects a lifetime longer than seven days in both the ordinary
reader and the worker (which executes the same validation function). A valid
expired snapshot still preserves historical findings with `unknown` coverage.
Tests cover excessive lifetimes, the exact allowed lifetime, ordinary expiry,
and the real Chromium worker path.

### P2 — Single-package OSV lookup had no page-count bound

Repeated continuation tokens were rejected, but a sequence of unique tokens
could issue an excessive number of requests within the existing overall timeout.
The single-package adapter now permits at most 20 pages, then reports an unknown
result. Completed multi-page responses continue to deduplicate findings.

The bounded regression terminates even on the old implementation: its simulated
server returns 25 pages, which the original code accepted. The corrected adapter
stops at 20 and reports incomplete coverage.

## Local verification

Local runtime: Node.js `24.22.3`, Python `3.12.16` on Linux.

| Check | Result |
| --- | --- |
| Original Node suite | 102 passed, 0 failed, 0 skipped |
| Original OSV builder tests | 4 passed |
| New CVSS/expiry negatives on original source | 2 expected failures |
| New pagination negative on original source | 1 expected failure |
| Updated complete Node suite | 107 passed, 0 failed, 0 skipped |
| OSV builder tests after changes | 4 passed |
| `git diff --check` | Passed |

The unchanged CI workflow remains the authority for its native Linux/Windows
matrix, pinned Playwright `1.65.1`, Chromium, and installation/build fixtures.
Local unit-test results do not claim a native Windows run or a new package release.
Installing the exact Playwright package succeeded locally; downloading its
Chromium archive returned HTTP 403 in this environment. No substitute browser
version is claimed as acceptance evidence. The worker regression is retained
in the original CI browser matrix.

## Postmerge delivery and bounded browser observations — 9 December 2026

The accepted runtime source is
[`e8eb1b9173ddc58f35def4266672ac8e510a2c4d`](https://github.com/levencode-labs/deploom-playground/commit/e8eb1b9173ddc58f35def4266672ac8e510a2c4d).
The original postmerge [regression run 48355141532](https://github.com/levencode-labs/deploom-playground/actions/runs/48355141532)
and [Pages deployment 48355141500](https://github.com/levencode-labs/deploom-playground/actions/runs/48355141500)
both completed successfully on attempt 1 for that exact commit. These are
postmerge results, separate from the earlier local Chromium download limitation.

The existing [public Sites mirror](https://deploom-migration-lab.beamyhorse.chatgpt.site)
was published as **version 20**, from Site source commit
`341084e5cb97d61ae0a4703d51647eb9a42d26b5`. Its source marker identifies the
same accepted GitHub runtime commit. The dated
[published-byte receipt](2026-12-09-sites-published-readback.json) records
**10/10 selected public files** returning HTTP 200 with SHA-256 values equal
to the prepared files. The selection includes the source marker, catalog,
four corrected runtime files, handbook coach, plan handoff, CVSS 4 dependency
and bundled OSV archive. This is a readback of those ten files, not a claim
that every public path was fetched independently.

A live Brave inspection exercised the following bounded set of public flows:

| Flow | Observed result |
| --- | --- |
| Home and handbook | Navigation worked; the handbook displayed 32 lessons in six chapters. |
| Range/lock exercise | The lock kept 1.2.4; disabling it selected 1.9.0. The original checkbox state was restored. |
| Webpack merge demonstration | The plan displayed the `mini-css-extract-plugin@0.9.0` conflict with its webpack 4 peer requirement. |
| Vitest demonstration | Two saved OSV records were displayed. |
| Single-package OSV lookup | After public package-name consent, `lodash@4.17.20` returned four records: two HIGH and two MEDIUM. |

No console errors or warnings were observed in the reviewed interactions.
No user project files were used or changed. The separate
[browser receipt](2026-12-09-sites-browser-receipt.json) retains the scope and
limits: this is not full UI, accessibility or cross-browser acceptance.
Live advisory counts are dated observations; the Vitest result describes its
saved demonstration records.

### P3 documentation correction — handbook lesson count

The Russian README still advertised 25 paragraphs. Executing the actual
catalog scripts in the order declared by `handbook.html` confirmed **six
chapters, 32 lessons and 32 unique lesson IDs**, matching the published UI.
The README now states 32. This follow-up changes documentation and retains
receipts; it does not change runtime assets or rebuild the Site archives or
public catalog. No new tests were added for the text correction.

## Further improvements

1. Keep the public site and any separately deployed mirror tied to explicit
   source revisions and published-byte readbacks.
2. Share advisory-response validation and request budgets between the package
   form, project audit, and snapshot adapters so they cannot drift independently.
3. Keep semantic UI checks for imports, peers, source provenance and unknown
   coverage alongside visual/browser checks as the handbook grows.

The new checks do not change the supported package-manager or platform matrix.

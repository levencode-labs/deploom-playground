# CVSS 4.0 pre-Codex engineering qualification

## Finding and change

The hosted OSV export retained CVSS 4.0 vectors after the previous audit, but the
browser scorer recognized only numeric scores and CVSS 3.x vectors. A valid v4
record without a published qualitative label therefore remained unrated.

The browser now includes the pinned FIRST CVSS 4.0 reference scorer, with local
variables and strict vector validation. The same scorer runs in the document and
the hosted-audit worker. Finding details expose the exact selected v4 vector,
version and `CVSS-B` / `BT` / `BE` / `BTE` designation. Unsupported or malformed
vectors remain unrated when no published label is available. Label precedence,
CVSS 3.x scores, affected-package severity overrides and freshness/coverage rules
are unchanged.

For example, the published OSV-data branch's `phoenix` / `EEF-CVE-2026-56812` row
contains `CVSS:4.0/AV:N/AC:L/AT:P/PR:N/UI:N/VC:N/VI:N/VA:L/SC:N/SI:N/SA:N` and no
legacy severity label. This vector evaluates to **6.3 / Medium / CVSS-B**, also
present with equivalent `E:X` in FIRST's pinned Base/Threat dataset. This result
only scores the supplied vector; it does not independently establish that an
installed package is affected.

## Local results

| Check | Result |
| --- | --- |
| Tracked Node unit suite | 102 passed |
| Python OSV export suite | 4 passed |
| FIRST MacroVector dataset | 270 / 270 comparisons passed |
| FIRST reference dataset | 66,331 / 66,331 comparisons passed; 25,061 invalid rows rejected |
| Original forms of URL-decoded invalid reference rows | 360 / 360 rejected |
| FIRST complete Base/Threat dataset | 419,904 / 419,904 comparisons passed |
| `git diff --check` | Passed |

The [machine-readable receipt](cvss4-reference.json) records the source commit,
all dataset hashes, scorer hash, runtime and counts. These are **486,865
comparisons**, not an exhaustive enumeration of all CVSS-BTE vectors. CI retains
a 336-case FIRST subset plus explicit parser, default-metric, modified-impact,
Supplemental-metric, scoring-metadata and worker assertions.

The local browser run could not start: the system Chromium wrapper had no binary,
and the pinned Playwright browser download returned HTTP 403. Native Linux and
Windows browser qualification is therefore required through the unchanged
Playground regression workflow before merge. This document records the local
checkpoint, not a claim that those future CI jobs passed.

No paid model or Codex trial was used. The scoring implementation and qualification
run offline once the pinned upstream source datasets are present.

## Sources and maintenance

- [FIRST CVSS 4.0 specification](https://www.first.org/cvss/v4.0/specification-document)
- [FIRST calculator commit](https://github.com/FIRSTdotorg/cvss-v4-calculator/tree/c5b0d409ae9f57c44264c6ce5f27d89298e1d32a)
- [FIRST validation dataset commit](https://github.com/FIRSTdotorg/cvss-resources/tree/d766d0c8ab4368b67bf27dd0e411eb481f05fdbb/vectorFiles)
- [Rebuild, license and qualification instructions](../../vendor/cvss4.README.md)

Upstream updates must be reviewed and repinned explicitly. The generator and full
reference check reject unexpected source hashes. CVSS is owned by FIRST.Org,
Inc. and is used by permission; the original BSD-2-Clause license is retained.

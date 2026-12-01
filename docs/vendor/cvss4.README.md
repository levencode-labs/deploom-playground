# CVSS 4.0 reference scorer

CVSS is owned by FIRST.Org, Inc. and is used by permission. The local scorer
derives from [FIRST's calculator](https://github.com/FIRSTdotorg/cvss-v4-calculator/tree/c5b0d409ae9f57c44264c6ce5f27d89298e1d32a)
at commit `c5b0d409ae9f57c44264c6ce5f27d89298e1d32a`. The BSD-2-Clause copyright,
conditions and disclaimer are included in `cvss4.js` and `cvss4.LICENSE`.

The upstream score equations, lookup table, MacroVector distances and metric
values are retained. The generated bundle declares upstream temporary variables
inside their functions, isolates the implementation from the page, and exports
`score(vector)` and `nomenclature(vector)`. Its parser rejects missing Base
metrics, unknown values, incorrect order, duplicates and extra text according to
[the CVSS 4.0 specification, Vector String / Table 23](https://www.first.org/cvss/v4.0/specification-document#Vector-String).
Invalid vectors return `null` and never supply a numeric score. Omitted optional
metrics use `X`. Threat and Environmental metrics participate in the score;
Supplemental metrics do not. `X` alone does not add a Threat or Environmental
designation.

The browser loads the scorer from this local file. No calculator service,
package CDN or model API is contacted. When a CVSS 4.0 vector supplies the selected
numeric severity, finding details retain its version, metric-group designation
(`CVSS-B`, `CVSS-BT`, `CVSS-BE` or `CVSS-BTE`) and complete source vector.
Published qualitative labels keep their existing precedence. Existing CVSS 3.x
base scoring and older label-only OSV snapshots remain supported.

## Reproduce the build and qualification

From the repository root, with the two upstream repositories checked out at the
exact commits below:

```sh
python tools/vendor_cvss4.py /path/to/cvss-v4-calculator
node --test tests/cvss4.test.js tests/severity.test.js
python tools/check_cvss4_reference.py /path/to/cvss-resources --output /tmp/cvss4-reference.json
```

The generator verifies six source file hashes before writing the bundle. The
qualification script verifies the hashes of FIRST's published datasets at
[`d766d0c8ab4368b67bf27dd0e411eb481f05fdbb`](https://github.com/FIRSTdotorg/cvss-resources/tree/d766d0c8ab4368b67bf27dd0e411eb481f05fdbb/vectorFiles).
It compares 270 MacroVector rows, all 66,331 reference rows and all 419,904
Base/Threat rows. The reference file includes invalid-input rows and descriptive
header lines marked invalid by its producer. For 360 invalid rows that the
upstream HTTP wrapper URL-decoded, both the original and decoded forms must be
rejected. The total is 486,865 comparisons; it is not a claim to have enumerated
the entire CVSS-BTE metric space.

The committed CI fixture contains all 270 MacroVector rows and every 997th
reference row (1-based), for 336 cases with pinned provenance. Dedicated tests
also cover invalid syntax, default metrics, modified impacts, Supplemental
metrics, global-variable isolation, hosted-data retention and browser worker
evaluation. The full qualification receipt is in
[`../audits/2026-12-01/cvss4-reference.json`](../audits/2026-12-01/cvss4-reference.json).

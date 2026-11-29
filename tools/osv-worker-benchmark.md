# N03 OSV snapshot Worker benchmark

On the dependency map, moving gzip decoding, JSON parsing and validation off the main thread reduced the median of the five fresh-run click p95s from 358.8 ms to 6.5 ms. The median cold result took 18.1 ms longer and the largest renderer's median peak RSS increased by 16.4 MiB. The implementation keeps the parsed index in the Worker and sends only the rows needed for a check and its results.

## Method

- Baseline commit `4d32fb11f6bda617a826729cd6cc97a9a3359543` from #13. Baseline `docs/hosted-audit.js` SHA-256 `3560533fbcf26c6a3acbda79144bbffb1d705d9e9acd977783655a8a63c56080`. [Baseline commit](https://github.com/levencode-labs/deploom-playground/commit/4d32fb11f6bda617a826729cd6cc97a9a3359543)
- Retained-index candidate `docs/hosted-audit.js` SHA-256 `979500cee82f3aa50c799153664bfccb378810f01e90dc76f90d12da2edf1cd0`.
- Both modes used the same 7,093,321-byte gzip with 68,610,981 decoded bytes, 235,497 rows and 228,078 packages. Its SHA-256 is `07a8c93903628b8ff5f5f00854cc53e8a46c2d8e88215608294f8fb18befb731`. OSV published it on November 28, 2026 at 01:33:43 UTC and it expires on December 5, 2026 at 01:33:43 UTC. [Pinned archive](https://raw.githubusercontent.com/levencode-labs/deploom-playground/ff008d30aa42554ebbf1465fe0cb2c2871acf3e0/osv-npm-v1.json.gz)
- The stale control used the 7,051,079-byte archive shipped with the baseline. Its SHA-256 is `7749efebe836c5f628bf4b6e7c11cc9a49c0e956b6db4c409e1076c7876d18c7`. It expired on November 28, 2026 at 03:33:18 UTC.
- November 29, 2026. Native Windows x64 build 26200, Intel i7-13700H, 20 logical CPUs and 63.5 GiB RAM. Chromium headless shell 156.0.8078.4, Playwright 1.66.0-alpha-2026-11-18 and Node v24.22.3. The project CI toolchain remains pinned independently.
- Five paired fresh starts in new Chromium processes with alternating variant order, followed by one stale pair. The static test server returns plain JSON as unavailable and serves the exact gzip over the fixed local range request. Cold time runs from the release of that response to the displayed advisory result and two animation frames. Four keyboard selections on each loaded page exercise the warm path. No additional snapshot request occurred after the cold result.
- A Chrome DevTools Protocol client sent trusted clicks to the dependency map's **Fit to view** button about every 25 ms during cold loading. Input delay runs from the event timestamp to the click listener, and does not include the subsequent paint. The Long Tasks API counts main-thread tasks of at least 50 ms. The nearest-rank click p95 here is the maximum for each run's 14–17 clicks.
- Windows reported process-lifetime peak working sets through `Get-Process`. The renderer column is the highest peak of a renderer attached to that browser. The sum of individual Chromium process peaks is an upper bound because processes may peak at different times. The simultaneous aggregate peak RSS was unavailable.

## Measured runs

Times are in milliseconds and resident memory is in MiB. A dash in the long task column means Chromium recorded no task of at least 50 ms during the cold interval. Warm is the median of four displayed results.

| Archive | Variant | Cold | Warm | Longest task | Click p95 | Clicks | Renderer peak | Sum of process peaks |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh | Baseline | 472.9 | 25.5 | 356 | 362.4 | 15 | 405.1 | 572.6 |
| Fresh | Worker | 494.7 | 22.3 | — | 6.5 | 15 | 415.6 | 708.2 |
| Fresh | Worker | 475.4 | 25.0 | — | 7.0 | 14 | 411.1 | 703.4 |
| Fresh | Baseline | 523.6 | 23.5 | 410 | 398.4 | 17 | 391.8 | 688.8 |
| Fresh | Baseline | 465.6 | 28.5 | 369 | 358.8 | 14 | 400.3 | 696.9 |
| Fresh | Worker | 491.0 | 22.6 | — | 2.8 | 16 | 423.5 | 720.9 |
| Fresh | Worker | 491.7 | 24.2 | — | 3.7 | 15 | 406.8 | 572.2 |
| Fresh | Baseline | 469.9 | 24.2 | 350 | 357.4 | 14 | 389.3 | 561.8 |
| Fresh | Baseline | 487.7 | 23.7 | 363 | 346.9 | 15 | 394.7 | 561.8 |
| Fresh | Worker | 474.4 | 23.4 | — | 8.6 | 15 | 400.5 | 567.3 |
| Stale | Baseline | 479.5 | 23.3 | 362 | 355.9 | 15 | 391.0 | 552.4 |
| Stale | Worker | 525.7 | 24.3 | — | 6.5 | 16 | 419.1 | 705.5 |

The fresh warm median across 20 individual selections was 24.4 ms for the baseline and 23.3 ms for the Worker. Each fresh baseline run recorded one Long Task, from 350 to 410 ms. The observed renderer ranges were 389.3–405.1 MiB for the baseline and 400.5–423.5 MiB for the Worker. One early smoke run that cloned the entire parsed object back to the main thread reached 1,355.8 ms cold, a 546 ms main-thread task and 668.0 MiB peak renderer RSS. This design was dropped.

Both variants produced identical English advisory text and URLs for each recorded selection, including four findings for the public lodash copy, expiry and UNKNOWN for stale negative results, and possible matches with unconfirmed provenance for the private namesake. No external requests, page errors or Worker errors occurred. The focused Chromium fixture also checks raw 200 and complete 206 transfers, cancellation during transfer, refresh after cancellation, cached reuse, malformed snapshot rejection, cancellation of an asynchronous match, and fallback when the Worker asset cannot start.

## Reproduce

Run with Node.js and Playwright. Set `PLAYWRIGHT_MODULE` and `PLAYGROUND_CHROME` if the dependencies or the installed Chromium binary are outside the defaults. Make the baseline commit available in the local Git object store and save the pinned gzip from the method section as `osv-npm-v1.json.gz`.

```text
node tools/measure_hosted_audit.cjs osv-npm-v1.json.gz 5 > n03-runs.json
```

After the pinned archive expires, set `N03_CLOCK_AT` to `2026-11-30T12:00:00Z` to replay its freshness and the stale control. This overrides `Date.now` in the test page and Worker. Monotonic timings and the archived bytes stay the same. The table used the real clock.

The timings cover one Windows machine, one headless Chromium build and a small dependency graph with a production-sized snapshot. Large project lookups, multi-source refresh memory and other browser engines have no performance measurement in this experiment.

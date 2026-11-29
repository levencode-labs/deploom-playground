# N03 OSV snapshot Worker benchmark

On the dependency map, moving gzip decoding, JSON parsing and validation off the main thread reduced the median of the five fresh-run click p95s from 367.0 ms to 6.7 ms. The median cold result changed from 521.6 to 510.6 ms and the largest renderer's median peak RSS changed from 393.7 to 381.5 MiB. The implementation keeps the parsed index in the Worker and sends only the rows needed for a check and its results.

## Method

- Baseline commit `4d32fb11f6bda617a826729cd6cc97a9a3359543` from #13. Baseline `docs/hosted-audit.js` SHA-256 `3560533fbcf26c6a3acbda79144bbffb1d705d9e9acd977783655a8a63c56080`. [Baseline commit](https://github.com/levencode-labs/deploom-playground/commit/4d32fb11f6bda617a826729cd6cc97a9a3359543)
- Retained-index candidate `docs/hosted-audit.js` SHA-256 `19cc8606ccf2a0e963205ae065474c07057b15094f0619fa714d8f6c0870895a`.
- Both modes used the same 7,093,321-byte gzip with 68,610,981 decoded bytes, 235,497 rows and 228,078 packages. Its SHA-256 is `07a8c93903628b8ff5f5f00854cc53e8a46c2d8e88215608294f8fb18befb731`. OSV published it on November 28, 2026 at 01:33:43 UTC and it expires on December 5, 2026 at 01:33:43 UTC. [Pinned archive](https://raw.githubusercontent.com/levencode-labs/deploom-playground/ff008d30aa42554ebbf1465fe0cb2c2871acf3e0/osv-npm-v1.json.gz)
- The stale control used the 7,051,079-byte archive shipped with the baseline. Its SHA-256 is `7749efebe836c5f628bf4b6e7c11cc9a49c0e956b6db4c409e1076c7876d18c7`. It expired on November 28, 2026 at 03:33:18 UTC.
- November 29, 2026. Native Windows x64 build 26200, Intel i7-13700H, 20 logical CPUs and 63.5 GiB RAM. Chromium headless shell 156.0.8078.4, Playwright 1.66.0-alpha-2026-11-18 and Node v24.22.3. The project CI toolchain remains pinned independently.
- Five paired fresh starts in new Chromium processes with alternating variant order, followed by one stale pair. The static test server returns plain JSON as unavailable and serves the exact gzip over the fixed local range request. Cold time runs from the release of that response to the displayed advisory result and two animation frames. Four keyboard selections on each loaded page exercise the warm path. No additional snapshot request occurred after the cold result.
- A Chrome DevTools Protocol client sent trusted clicks to the dependency map's **Fit to view** button about every 25 ms during cold loading. Input delay runs from the event timestamp to the click listener, and does not include the subsequent paint. The Long Tasks API counts main-thread tasks of at least 50 ms. The nearest-rank click p95 here is the maximum for each run's 15–19 clicks.
- Windows reported process-lifetime peak working sets through `Get-Process`. The renderer column is the highest peak of a renderer attached to that browser. The sum of individual Chromium process peaks is an upper bound because processes may peak at different times. The simultaneous aggregate peak RSS was unavailable.

## Measured runs

Times are in milliseconds and resident memory is in MiB. A dash in the long task column means Chromium recorded no task of at least 50 ms during the cold interval. Warm is the median of four displayed results.

| Archive | Variant | Cold | Warm | Longest task | Click p95 | Clicks | Renderer peak | Sum of process peaks |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh | Baseline | 581.1 | 25.0 | 447 | 452.2 | 19 | 393.7 | 554.9 |
| Fresh | Worker | 510.6 | 26.8 | — | 4.3 | 16 | 390.2 | 571.9 |
| Fresh | Worker | 478.7 | 27.2 | — | 6.7 | 15 | 399.2 | 692.7 |
| Fresh | Baseline | 473.4 | 26.6 | 375 | 347.6 | 15 | 396.7 | 684.8 |
| Fresh | Baseline | 476.7 | 24.5 | 348 | 322.6 | 15 | 391.4 | 561.2 |
| Fresh | Worker | 479.7 | 26.8 | — | 8.3 | 15 | 381.5 | 567.8 |
| Fresh | Worker | 545.4 | 24.6 | — | 4.4 | 17 | 379.2 | 551.7 |
| Fresh | Baseline | 595.4 | 26.8 | 464 | 463.1 | 19 | 401.9 | 638.0 |
| Fresh | Baseline | 521.6 | 26.8 | 393 | 367.0 | 17 | 389.4 | 553.9 |
| Fresh | Worker | 545.0 | 24.9 | — | 8.1 | 16 | 381.4 | 671.4 |
| Stale | Baseline | 501.1 | 26.3 | 370 | 362.9 | 16 | 397.0 | 564.5 |
| Stale | Worker | 561.3 | 26.3 | — | 11.9 | 17 | 415.4 | 705.6 |

The fresh warm median across 20 individual selections was 26.4 ms for the baseline and 26.6 ms for the Worker. Each fresh baseline run recorded one Long Task, from 348 to 464 ms. The observed renderer ranges were 389.4–401.9 MiB for the baseline and 379.2–399.2 MiB for the Worker. One early smoke run that cloned the entire parsed object back to the main thread reached 1,355.8 ms cold, a 546 ms main-thread task and 668.0 MiB peak renderer RSS. This design was dropped.

Both variants produced identical English advisory text and URLs for each recorded selection, including four findings for the public lodash copy, expiry and UNKNOWN for stale negative results, and possible matches with unconfirmed provenance for the private namesake. No external requests, page errors or Worker errors occurred. The focused Chromium fixture also checks raw 200 and complete 206 transfers, cancellation during transfer, refresh after cancellation, cached reuse, malformed snapshot rejection, cancellation of a 30,000-row check with a short follow-up on the same Worker, and fallback when the Worker asset cannot start. Separate view fixtures hold the release catalog until after expiry and verify that the tree retains dated positive observations through a Worker crash and an offline refresh, then replaces them on a newer edition. The tree and package audit both treat a result as unknown when a fresh Worker message arrives after expiry. Positive findings keep their dates and source.

## Reproduce

Run with Node.js and Playwright. Set `PLAYWRIGHT_MODULE` and `PLAYGROUND_CHROME` if the dependencies or the installed Chromium binary are outside the defaults. Make the baseline commit available in the local Git object store and save the pinned gzip from the method section as `osv-npm-v1.json.gz`.

```text
node tools/measure_hosted_audit.cjs osv-npm-v1.json.gz 5 > n03-runs.json
```

After the pinned archive expires, set `N03_CLOCK_AT` to `2026-11-30T12:00:00Z` to replay its freshness and the stale control. This overrides `Date.now` in the test page and Worker. Monotonic timings and the archived bytes stay the same. The table used the real clock.

The timings cover one Windows machine, one headless Chromium build and a small dependency graph with a production-sized snapshot. Large project lookups, multi-source refresh memory and other browser engines have no performance measurement in this experiment.

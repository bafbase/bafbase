+++
title = "Benchmarks"
weight = 6
summary = "3-way head-to-head throughput, latency, memory, and binary size comparison: BafBase vs PocketBase 0.40.6 vs TrailBase v0.38.0."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`baf 0.0.37 --optimized --strip`, pure Baf + `emsql v0.0.11`), **PocketBase `0.40.6`** (Go + `modernc.org/sqlite`), and **TrailBase `v0.38.0`** (Rust + Axum + C SQLite 3.55.0) side by side on the same Linux machine using:

- Identical schema (`authors` auth users + `posts` with indexes, foreign key cascade, and row-level read rule `published = true || author = @auth.id`)
- Identical seed data (20 authors, 2,000 posts; seed timing measures only the 2,000 post inserts, excluding password hashing)
- Identical list semantics across all three servers, including paginated `COUNT(*)` totals (`count=true` on TrailBase)
- Persistent HTTP/1.1 keep-alive connections across 8 concurrent reader threads and 1 durable writer thread (3 seconds per workload, `/tmp`)
- Default logging: each server writes one request log entry per request. BafBase's optional [audit log](../library-and-deploy/#audit-log) is off, as it is by default, since the other two have no equivalent

The numbers are medians of three rounds. No server had HTTP errors.

## 3-Way Head-to-Head Results

| Workload | BafBase req/s | BafBase p99 | PocketBase req/s | PocketBase p99 | TrailBase req/s | TrailBase p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Point read by ID (8w) | **19,040.7** | **1.83 ms** | 13,004.4 | 2.06 ms | 16,030.8 | 1.91 ms |
| Filtered + sorted list (8w) | **13,297.7** | 2.44 ms | 6,727.2 | 2.17 ms | 11,992.5 | **1.42 ms** |
| List + relation expand (8w) | **12,153.2** | 1.58 ms | 4,513.1 | 2.87 ms | 9,905.9 | **1.54 ms** |
| Auth rule list (8w) | **7,552.2** | **1.92 ms** | 1,815.7 | 6.25 ms | 4,391.6 | 2.59 ms |
| Create record (1w) | **12,816.6** | 0.18 ms | 4,182.7 | 0.62 ms | 10,783.8 | **0.15 ms** |
| Update record (1w) | **13,097.4** | 0.18 ms | 3,273.7 | 0.73 ms | 11,428.1 | **0.14 ms** |
| Batch create 20 rows (1w) | **2,434.5** | **0.80 ms** | 385.5 | 3.63 ms | 1,632.1 | 0.84 ms |

### Footprint & Bulk Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **33.6 ms** | 212.2 ms *(6.32×)* | 56.3 ms *(1.68×)* |
| Process RSS at end | 131.8 MB | **120.0 MB** | 125.0 MB |
| Binary size | **5.0 MB** | 32.0 MB *(6.4×)* | 82.0 MB *(16.3×)* |

### Takeaways

- **vs PocketBase:** BafBase has **1.46×–6.32× the throughput** across every workload, seeds **6.32× faster**, and ships a **6.4× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase has the higher throughput on **all 7 workloads (1.11×–1.72×)**: point reads (1.19×), filtered + sorted lists (1.11×), list + relation expand (1.23×), auth-rule lists (1.72×), single-row creates (1.19×), single-row updates (1.15×) and 20-row transactional batches (1.49×). It seeds 1.68× faster and has a 16.3× smaller binary. TrailBase has the lower p99 latency on 4 of the 7.
- **Memory** is about the same for all three, with BafBase using the most.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# BafBase alone
python3 bench/compare.py --bafbase-only
```

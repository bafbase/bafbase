+++
title = "Benchmarks"
weight = 6
summary = "3-way head-to-head throughput, latency, memory, and binary size comparison: BafBase vs PocketBase 0.40.6 vs TrailBase v0.38.0."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`baf 0.0.26 --optimized --strip`, pure Baf + `emsql v0.0.11`), **PocketBase `0.40.6`** (Go + `modernc.org/sqlite`), and **TrailBase `v0.38.0`** (Rust + Axum + C SQLite 3.55.0) side by side on the same Linux machine using:

- Identical schema (`authors` auth users + `posts` with indexes, foreign key cascade, and row-level read rule `published = true || author = @auth.id`)
- Identical seed data (20 authors, 2,000 posts; seed timing measures only the 2,000 post inserts, excluding password hashing)
- Identical list semantics across all three servers, including paginated `COUNT(*)` totals (`count=true` on TrailBase)
- Persistent HTTP/1.1 keep-alive connections across 8 concurrent reader threads and 1 durable writer thread (3 seconds per workload, `/tmp`)

## 3-Way Head-to-Head Results

| Workload | BafBase req/s | BafBase p99 | PocketBase req/s | PocketBase p99 | TrailBase req/s | TrailBase p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Point read by ID (8w) | **18,762.0** | **1.81 ms** | 12,672.2 | 2.09 ms | 15,834.1 | 1.96 ms |
| Filtered + sorted list (8w) | **13,259.6** | 2.54 ms | 6,590.6 | 2.23 ms | 12,174.0 | **1.49 ms** |
| List + relation expand (8w) | **11,963.8** | 1.68 ms | 4,423.8 | 2.99 ms | 9,018.4 | **1.52 ms** |
| Auth rule list (8w) | **7,826.0** | **1.98 ms** | 1,786.4 | 6.50 ms | 4,351.7 | 2.67 ms |
| Create record (1w) | **13,319.3** | 0.19 ms | 4,158.4 | 0.62 ms | 10,215.3 | **0.17 ms** |
| Update record (1w) | **13,362.9** | 0.20 ms | 3,193.9 | 0.76 ms | 11,647.4 | **0.14 ms** |
| Batch create 20 rows (1w) | **2,727.5** | 0.78 ms | 385.6 | 3.51 ms | 1,955.0\* | **0.72 ms** |

### Footprint & Bulk Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **28.3 ms** | 212.2 ms *(7.50×)* | 56.7 ms *(2.00×)* |
| Process RSS at end | 128.1 MB | 120.1 MB | **119.2 MB** |
| Binary size | **4.1 MB** | 32.0 MB *(7.8×)* | 82.0 MB *(20.0×)* |

*\* In this run TrailBase logged HTTP errors on `Batch create 20 rows (1w)`; BafBase and PocketBase had 0 errors across all workloads.*

### Takeaways

- **vs PocketBase:** BafBase is **1.48×–7.07× faster** across every workload, **7.50× faster** at bulk seeding, and ships a **7.8× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase wins **all 7 of 7 workloads (1.09×–1.80×)** — **point reads (1.18×)**, **filtered + sorted lists (1.09×)**, **list + relation expand (1.33×)**, **auth-rule lists (1.80×)**, **single-row creates (1.30×)**, **single-row updates (1.15×)**, and **20-row transactional batches (~1.40×, 0 errors)** — plus **2.00× faster bulk seeding** and a **20.0× smaller binary** (4.1 MB vs 82.0 MB).

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# BafBase alone
python3 bench/compare.py --bafbase-only
```

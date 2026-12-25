+++
title = "Benchmarks"
weight = 6
summary = "3-way head-to-head throughput, latency, memory, and binary size comparison: BafBase vs PocketBase 0.40.6 vs TrailBase v0.38.0."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`baf 0.0.25 --optimized --strip`, pure Baf + `emsql v0.0.5`), **PocketBase `0.40.6`** (Go + `modernc.org/sqlite`), and **TrailBase `v0.38.0`** (Rust + Axum + C SQLite 3.55.0) side by side on the same Linux machine using:

- Identical schema (`authors` auth users + `posts` with indexes, foreign key cascade, and row-level read rule `published = true || author = @auth.id`)
- Identical seed data (20 authors, 2,000 posts; seed timing measures only the 2,000 post inserts, excluding password hashing)
- Persistent HTTP/1.1 keep-alive connections across 8 concurrent reader threads and 1 durable writer thread (3 seconds per workload, `/tmp`)

## 3-Way Head-to-Head Results

| Workload | BafBase req/s | BafBase p99 | PocketBase req/s | PocketBase p99 | TrailBase req/s | TrailBase p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Point read by ID (8w) | **18,535.6** | **1.90 ms** | 12,557.9 | 2.15 ms | 15,433.1 | 2.03 ms |
| Filtered + sorted list (8w) | 12,473.6 | 1.93 ms | 6,645.4 | 2.19 ms | **14,698.7** | **1.68 ms** |
| List + relation expand (8w) | 11,203.1 | **1.53 ms** | 4,479.8 | 2.95 ms | **13,631.4** | 1.56 ms |
| Auth rule list (8w) | **7,495.6** | **2.03 ms** | 1,801.8 | 6.16 ms | 4,990.9 | 2.33 ms |
| Create record (1w) | **12,061.8** | 0.26 ms | 4,215.8 | 0.61 ms | 9,664.3 | **0.17 ms** |
| Update record (1w) | **11,941.2** | 0.26 ms | 3,346.2 | 0.72 ms | 11,776.5 | **0.15 ms** |
| Batch create 20 rows (1w) | **2,404.3** | **0.91 ms** | 392.8 | 3.65 ms | 1,528.0 | 0.95 ms |

### Footprint & Bulk Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **44.5 ms** | 207.6 ms *(4.67×)* | 48.3 ms *(1.09×)* |
| Process RSS at end | **64.4 MB** | 119.6 MB *(1.86×)* | 133.7 MB *(2.08×)* |
| Binary size | **4.1 MB** | 32.0 MB *(7.8×)* | 82.0 MB *(20.0×)* |

### Takeaways

- **vs PocketBase:** BafBase is **1.48×–6.12× faster** across every workload, **4.67× faster** at bulk seeding, uses **1.86× less RAM**, and ships a **7.8× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase wins **5 of 7 workloads** — **point reads (1.20×)**, **auth-rule lists (1.50×)**, **single-row creates (1.25×)**, **single-row updates**, and **20-row transactional batches (1.57×)** — plus **4 of 7 p99 latencies** and **bulk seeding (1.09×)**, with **2.08× less RAM** and a **20× smaller binary** (4.1 MB vs 82.0 MB). Even on `List + relation expand`, BafBase achieves lower p99 latency (`1.53 ms` vs `1.56 ms`) while computing `COUNT(*)` totals that TrailBase skips.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# BafBase alone
python3 bench/compare.py --bafbase-only
```

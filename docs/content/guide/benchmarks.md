+++
title = "Benchmarks"
weight = 6
summary = "3-way head-to-head throughput, latency, memory, and binary size comparison: BafBase vs PocketBase 0.40.6 vs TrailBase v0.38.0."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`baf 0.0.26 --optimized --strip`, pure Baf + `emsql v0.0.9`), **PocketBase `0.40.6`** (Go + `modernc.org/sqlite`), and **TrailBase `v0.38.0`** (Rust + Axum + C SQLite 3.55.0) side by side on the same Linux machine using:

- Identical schema (`authors` auth users + `posts` with indexes, foreign key cascade, and row-level read rule `published = true || author = @auth.id`)
- Identical seed data (20 authors, 2,000 posts; seed timing measures only the 2,000 post inserts, excluding password hashing)
- Persistent HTTP/1.1 keep-alive connections across 8 concurrent reader threads and 1 durable writer thread (3 seconds per workload, `/tmp`)

## 3-Way Head-to-Head Results

| Workload | BafBase req/s | BafBase p99 | PocketBase req/s | PocketBase p99 | TrailBase req/s | TrailBase p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Point read by ID (8w) | **18,891.7** | **1.79 ms** | 12,767.1 | 2.10 ms | 15,698.6 | 1.94 ms |
| Filtered + sorted list (8w) | 12,738.5 | 1.76 ms | 6,666.4 | 2.20 ms | **14,391.0** | **1.64 ms** |
| List + relation expand (8w) | 11,354.5 | **1.50 ms** | 4,426.1 | 3.13 ms | **13,363.2** | 1.52 ms |
| Auth rule list (8w) | **7,688.5** | **2.00 ms** | 1,793.5 | 6.15 ms | 5,239.0 | 2.16 ms |
| Create record (1w) | **13,145.3** | 0.19 ms | 4,217.2 | 0.62 ms | 9,958.0 | **0.16 ms** |
| Update record (1w) | **13,166.3** | 0.19 ms | 3,325.8 | 0.73 ms | 11,935.2 | **0.13 ms** |
| Batch create 20 rows (1w) | **2,599.2** | 0.81 ms | 391.6 | 3.50 ms | 1,867.8\* | **0.75 ms** |

### Footprint & Bulk Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **34.8 ms** | 208.8 ms *(6.00×)* | 54.2 ms *(1.56×)* |
| Process RSS at end | 128.2 MB | **119.7 MB** | 120.7 MB |
| Binary size | **4.0 MB** | 32.0 MB *(8.0×)* | 82.0 MB *(20.5×)* |

*\* In this run TrailBase logged HTTP errors on `Batch create 20 rows (1w)`; BafBase and PocketBase had 0 errors across all workloads.*

### Takeaways

- **vs PocketBase:** BafBase is **1.48×–6.64× faster** across every workload, **6.00× faster** at bulk seeding, and ships an **8× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase wins **5 of 7 workloads** — **point reads (1.20×)**, **auth-rule lists (1.47×)**, **single-row creates (1.32×)**, **single-row updates (1.10×)**, and **20-row transactional batches (~1.39×, 0 errors)** — plus **3 of 7 p99 latencies** and **bulk seeding (1.56×)**, with a **20.5× smaller binary** (4.0 MB vs 82.0 MB). Even on `List + relation expand`, BafBase achieves lower p99 latency (`1.50 ms` vs `1.52 ms`) while computing `COUNT(*)` totals that TrailBase skips.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# BafBase alone
python3 bench/compare.py --bafbase-only
```

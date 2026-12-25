+++
title = "Benchmarks"
weight = 6
summary = "3-way head-to-head throughput, latency, memory, and binary size comparison: BafBase vs PocketBase 0.40.6 vs TrailBase v0.38.0."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`--optimized --strip`, pure Baf + `emsql`), **PocketBase `0.40.6`** (Go + `modernc.org/sqlite`), and **TrailBase `v0.38.0`** (Rust + Axum + C SQLite 3.55.0) side by side on the same Linux machine using:

- Identical schema (`authors` auth users + `posts` with indexes, foreign key cascade, and row-level read rule `published = true || author = @auth.id`)
- Identical seed data (20 authors, 2,000 posts; seed timing measures only the 2,000 post inserts, excluding password hashing)
- Persistent HTTP/1.1 keep-alive connections across 8 concurrent reader threads and 1 durable writer thread (3 seconds per workload, `/tmp`)

## 3-Way Head-to-Head Results

| Workload | BafBase req/s | BafBase p99 | PocketBase req/s | PocketBase p99 | TrailBase req/s | TrailBase p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Point read by ID (8w) | **17,489.5** | **2.03 ms** | 12,003.8 | 2.49 ms | 14,444.9 | 2.20 ms |
| Filtered + sorted list (8w) | 10,013.5 | 2.07 ms | 6,266.0 | 3.13 ms | **13,550.8** | **1.92 ms** |
| List + relation expand (8w) | 7,118.8 | 2.87 ms | 3,712.2 | 4.70 ms | **12,872.9** | **1.88 ms** |
| Auth rule list (8w) | **6,533.6** | **3.00 ms** | 1,541.2 | 8.56 ms | 4,860.7 | 3.70 ms |
| Create record (1w) | **10,145.6** | 0.38 ms | 3,970.2 | 0.68 ms | 9,892.1 | **0.18 ms** |
| Update record (1w) | 9,833.4 | 0.56 ms | 3,151.9 | 0.81 ms | **10,741.8** | **0.16 ms** |
| Batch create 20 rows (1w) | **1,892.2** | 1.50 ms | 378.0 | 5.15 ms | 1,724.2 | **1.01 ms** |

### Footprint & Bulk Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **46.0 ms** | 221.7 ms *(4.82×)* | 57.8 ms *(1.26×)* |
| Process RSS at end | **59.6 MB** | 120.8 MB *(2.03×)* | 132.6 MB *(2.22×)* |
| Binary size | **4.0 MB** | 32.0 MB *(8.0×)* | 82.0 MB *(20.5×)* |

### Takeaways

- **vs PocketBase:** BafBase is **1.46×–5.01× faster** across every workload, **4.82× faster** at bulk seeding, uses **2.03× less RAM**, and ships an **8× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase wins on **point reads (1.21×)**, **auth-rule lists (1.34×)**, **single-row creates (1.03×)**, **20-row transactional batches (1.10×)**, and **bulk seeding (1.26×)**, with **2.22× less RAM** and a **20.5× smaller binary** (4.0 MB vs 82.0 MB).
- **Note on list totals:** Both BafBase and PocketBase compute `COUNT(*)` (`total_items` / `total_pages`) on list queries by default, whereas TrailBase omits total counts unless requested.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# BafBase alone
python3 bench/compare.py --bafbase-only
```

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
| Point read by ID (8w) | **17,339.1** | **2.05 ms** | 11,960.1 | 2.49 ms | 14,416.3 | 2.22 ms |
| Filtered + sorted list (8w) | 11,700.1 | 2.06 ms | 6,330.8 | 3.12 ms | **13,339.1** | **1.95 ms** |
| List + relation expand (8w) | 10,036.2 | 2.04 ms | 4,266.9 | 3.94 ms | **12,565.2** | **1.81 ms** |
| Auth rule list (8w) | **6,510.4** | **2.94 ms** | 1,713.4 | 7.44 ms | 4,811.9 | 3.74 ms |
| Create record (1w) | **11,189.7** | 0.31 ms | 3,976.1 | 0.66 ms | 9,659.2 | **0.18 ms** |
| Update record (1w) | **10,082.2** | 0.56 ms | 3,128.8 | 0.84 ms | 9,798.9 | **0.18 ms** |
| Batch create 20 rows (1w) | **2,120.3** | 1.32 ms | 378.2 | 5.29 ms | 1,752.6 | **1.03 ms** |

### Footprint & Bulk Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **50.1 ms** | 223.5 ms *(4.46×)* | 65.1 ms *(1.30×)* |
| Process RSS at end | **59.5 MB** | 119.5 MB *(2.01×)* | 133.0 MB *(2.24×)* |
| Binary size | **4.0 MB** | 32.0 MB *(8.0×)* | 82.0 MB *(20.5×)* |

### Takeaways

- **vs PocketBase:** BafBase is **1.45×–5.61× faster** across every workload, **4.46× faster** at bulk seeding, uses **2.01× less RAM**, and ships an **8× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase wins **5 of 7 workloads** — **point reads (1.20×)**, **auth-rule lists (1.35×)**, **single-row creates (1.16×)**, **single-row updates (1.03×)**, and **20-row transactional batches (1.21×)** — plus **bulk seeding (1.30×)**, with **2.24× less RAM** and a **20.5× smaller binary** (4.0 MB vs 82.0 MB).
- **Note on list totals:** Both BafBase and PocketBase compute `COUNT(*)` (`total_items` / `total_pages`) on list queries by default (~35% of list query CPU), whereas TrailBase omits total counts unless requested.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# BafBase alone
python3 bench/compare.py --bafbase-only
```

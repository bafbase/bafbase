+++
title = "Benchmarks"
weight = 6
summary = "3-way head-to-head throughput, latency, memory, and binary size comparison: BafBase vs PocketBase 0.40.6 vs TrailBase v0.38.0."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`--optimized --strip`, pure Baf + `emsql`), **PocketBase `0.40.6`** (Go + `modernc.org/sqlite`), and **TrailBase `v0.38.0`** (Rust + Axum + C SQLite 3.55.0) side by side on the same Linux machine using:

- Identical schema (`authors` auth users + `posts` with indexes, foreign key cascade, and row-level read rule `published = true || author = @auth.id`)
- Identical seed data (20 authors, 2,000 posts)
- Persistent HTTP/1.1 keep-alive connections across 8 concurrent reader threads and 1 durable writer thread (3 seconds per workload, `/tmp`)

## 3-Way Head-to-Head Results

| Workload | BafBase req/s | BafBase p99 | PocketBase req/s | PocketBase p99 | TrailBase req/s | TrailBase p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Point read by ID (8w) | **17,334.0** | **2.05 ms** | 11,918.7 | 2.57 ms | 14,428.1 | 2.25 ms |
| Filtered + sorted list (8w) | 10,127.0 | **1.87 ms** | 6,241.3 | 3.11 ms | **13,306.7** | 2.02 ms |
| List + relation expand (8w) | 7,182.6 | 2.79 ms | 4,205.3 | 3.97 ms | **12,799.1** | **1.85 ms** |
| Auth rule list (8w) | **6,596.0** | **3.08 ms** | 1,719.4 | 7.44 ms | 4,790.2 | 3.82 ms |
| Create record (1w) | **10,564.9** | 0.32 ms | 3,950.6 | 0.70 ms | 9,585.4 | **0.19 ms** |
| Update record (1w) | 10,036.4 | 0.55 ms | 3,149.8 | 0.83 ms | **10,699.5** | **0.16 ms** |
| Batch create 20 rows (1w) | **1,818.4** | **1.73 ms** | 377.3 | 5.24 ms | 1,403.1 | 1.77 ms |

### Footprint & Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Binary size | **4.0 MB** | 32.0 MB *(8.0×)* | 82.0 MB *(20.5×)* |
| Process RSS at end | **59.8 MB** | 119.6 MB *(2.00×)* | 129.5 MB *(2.17×)* |
| Seed 2,000 posts | 1.05 s | 2.14 s | **0.33 s** |

### Takeaways

- **vs PocketBase:** BafBase is **1.45×–4.82× faster** across every single workload while using **2.0× less RAM** and an **8× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase beats TrailBase on **point reads (1.20×)**, **auth-rule lists (1.38×)**, **single-row creates (1.10×)**, and **20-row transactional batches (1.30×)**, with **2.17× less RAM** and a **20.5× smaller binary** (4.0 MB vs 82.0 MB).
- **Note on list totals:** Both BafBase and PocketBase compute `COUNT(*)` (`total_items` / `total_pages`) on list queries by default, whereas TrailBase omits total counts unless requested. Even with `COUNT(*)` included, BafBase achieves lower p99 latency (`1.87 ms` vs `2.02 ms`) on filtered + sorted lists.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# BafBase alone
python3 bench/compare.py --bafbase-only
```

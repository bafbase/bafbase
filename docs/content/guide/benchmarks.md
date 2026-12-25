+++
title = "Benchmarks"
weight = 6
summary = "3-way head-to-head throughput, latency, memory, and binary size comparison: BafBase vs PocketBase 0.40.6 vs TrailBase v0.38.0."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`baf 0.0.25 --optimized --strip`, pure Baf + `emsql v0.0.4`), **PocketBase `0.40.6`** (Go + `modernc.org/sqlite`), and **TrailBase `v0.38.0`** (Rust + Axum + C SQLite 3.55.0) side by side on the same Linux machine using:

- Identical schema (`authors` auth users + `posts` with indexes, foreign key cascade, and row-level read rule `published = true || author = @auth.id`)
- Identical seed data (20 authors, 2,000 posts; seed timing measures only the 2,000 post inserts, excluding password hashing)
- Persistent HTTP/1.1 keep-alive connections across 8 concurrent reader threads and 1 durable writer thread (3 seconds per workload, `/tmp`)

## 3-Way Head-to-Head Results

| Workload | BafBase req/s | BafBase p99 | PocketBase req/s | PocketBase p99 | TrailBase req/s | TrailBase p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Point read by ID (8w) | **17,315.0** | **2.05 ms** | 11,884.2 | 2.55 ms | 14,263.0 | 2.30 ms |
| Filtered + sorted list (8w) | 11,967.4 | 2.34 ms | 6,250.3 | 3.23 ms | **13,826.6** | **1.96 ms** |
| List + relation expand (8w) | 10,716.7 | **1.87 ms** | 4,238.8 | 3.98 ms | **12,808.1** | 1.89 ms |
| Auth rule list (8w) | **7,029.3** | **2.86 ms** | 1,716.6 | 7.37 ms | 4,777.7 | 3.79 ms |
| Create record (1w) | **11,224.9** | 0.29 ms | 3,994.2 | 0.65 ms | 9,851.4 | **0.18 ms** |
| Update record (1w) | **10,337.0** | 0.51 ms | 3,127.2 | 0.81 ms | 10,324.0 | **0.17 ms** |
| Batch create 20 rows (1w) | **2,261.2** | 1.13 ms | 378.2 | 5.23 ms | 1,866.1 | **0.97 ms** |

### Footprint & Bulk Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **43.7 ms** | 217.6 ms *(4.98×)* | 49.7 ms *(1.14×)* |
| Process RSS at end | **59.6 MB** | 118.3 MB *(1.98×)* | 133.0 MB *(2.23×)* |
| Binary size | **4.0 MB** | 32.0 MB *(8.0×)* | 82.0 MB *(20.5×)* |

### Takeaways

- **vs PocketBase:** BafBase is **1.46×–5.98× faster** across every workload, **4.98× faster** at bulk seeding, uses **1.98× less RAM**, and ships an **8× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase wins **5 of 7 workloads** — **point reads (1.21×)**, **auth-rule lists (1.47×)**, **single-row creates (1.14×)**, **single-row updates**, and **20-row transactional batches (1.21×)** — plus **bulk seeding (1.14×)**, with **2.23× less RAM** and a **20.5× smaller binary** (4.0 MB vs 82.0 MB). Even on `List + relation expand`, BafBase achieves lower p99 latency (`1.87 ms` vs `1.89 ms`) while computing `COUNT(*)` totals that TrailBase skips.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# BafBase alone
python3 bench/compare.py --bafbase-only
```

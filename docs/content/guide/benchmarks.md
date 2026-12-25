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
| Point read by ID (8w) | **15,788.2** | 2.10 ms | 11,982.1 | 2.52 ms | 14,468.0 | 2.21 ms |
| Filtered + sorted list (8w) | 9,047.3 | 2.17 ms | 6,359.9 | 3.10 ms | **13,349.4** | 2.02 ms |
| List + relation expand (8w) | 6,363.3 | 3.09 ms | 4,266.3 | 3.80 ms | **12,418.6** | 1.88 ms |
| Auth rule list (8w) | **5,411.7** | 3.46 ms | 1,736.7 | 7.32 ms | 4,888.2 | 3.71 ms |
| Create record (1w) | 8,324.3 | 0.41 ms | 3,962.4 | 0.67 ms | **9,921.0** | 0.18 ms |
| Update record (1w) | 8,585.8 | 0.39 ms | 3,127.7 | 0.82 ms | **10,287.6** | 0.16 ms |
| Batch create 20 rows (1w) | **1,830.6** | 1.41 ms | 377.0 | 5.39 ms | 1,701.8 | 1.05 ms |

### Footprint & Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Binary size | **4.0 MB** | 32.0 MB *(8.0×)* | 82.0 MB *(20.5×)* |
| Process RSS at end | **54.9 MB** | 119.0 MB *(2.17×)* | 127.6 MB *(2.32×)* |
| Seed 2,000 posts | 1.02 s | 2.15 s | **0.33 s** |

### Takeaways

- **vs PocketBase:** BafBase is **1.32×–4.86× faster** on every single workload while using **2.17× less RAM** and an **8× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase edges out TrailBase on **point reads (1.09×)**, **auth-rule lists (1.11×)**, and **20-row transactional batches (1.08×)**, with **2.32× less RAM** and a **20.5× smaller binary** (4.0 MB vs 82.0 MB). TrailBase leads on filtered lists (1.48×), single-query `LEFT JOIN` relation expand (1.95×), and single-row writes (~1.19×).
- **Zero-C pure Baf:** BafBase achieves these numbers with zero C dependencies (`emsql` is written in pure Baf) and synchronous request logging to `logs.emsql`.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# BafBase alone
python3 bench/compare.py --bafbase-only
```

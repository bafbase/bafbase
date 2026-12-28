+++
title = "Benchmarks"
weight = 6
summary = "3-way head-to-head throughput, latency, memory, and binary size comparison: BafBase vs PocketBase 0.40.6 vs TrailBase v0.38.0."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`baf 0.0.38 --optimized --strip`, pure Baf + `emsql v0.0.15`), **PocketBase `0.40.6`** (Go + `modernc.org/sqlite`), and **TrailBase `v0.38.0`** (Rust + Axum + C SQLite 3.55.0) side by side on the same Linux machine (AMD Ryzen 7 7840HS) using:

- Identical schema (`authors` auth users + `posts` with indexes, foreign key cascade, and row-level read rule `published = true || author = @auth.id`)
- Identical seed data (20 authors, 2,000 posts; seed timing measures only the 2,000 post inserts, excluding password hashing)
- Identical list semantics across all three servers, including paginated `COUNT(*)` totals (`count=true` on TrailBase)
- Persistent HTTP/1.1 keep-alive connections, with the number of concurrent clients in the table (`8w` is 8), and 1.5 seconds per workload
- Databases on a real disk (NVMe SSD, btrfs), not in `/tmp`, which is often in memory
- The default durability of each server. None of the three waits for the disk on every write, so a power loss can undo the latest writes. See [Durability](../library-and-deploy/#durability)
- Default logging: each server writes one request log entry per request. BafBase's optional [audit log](../library-and-deploy/#audit-log) is off, as it is by default, since the other two have no equivalent

The numbers are medians of three rounds. No server had HTTP errors. The client is written in Python and takes part of the time itself, so a faster client gives other numbers, mostly with larger differences for reads.

## 3-Way Head-to-Head Results

| Workload | BafBase req/s | BafBase p99 | PocketBase req/s | PocketBase p99 | TrailBase req/s | TrailBase p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Point read by ID (8w) | **18,809.8** | **1.84 ms** | 12,312.3 | 2.14 ms | 14,770.1 | 2.09 ms |
| Filtered + sorted list (8w) | **13,248.2** | 2.52 ms | 6,598.6 | 2.28 ms | 11,165.0 | **1.57 ms** |
| List + relation expand (8w) | **12,197.9** | 1.82 ms | 4,401.0 | 3.17 ms | 8,966.0 | **1.76 ms** |
| Auth rule list (8w) | **9,166.5** | **1.70 ms** | 1,788.5 | 6.52 ms | 3,972.6 | 3.08 ms |
| Create record (1w) | **8,378.1** | **0.27 ms** | 2,867.4 | 1.07 ms | 5,994.0 | 0.35 ms |
| Update record (1w) | **8,461.6** | 0.28 ms | 2,200.3 | 1.19 ms | 7,341.2 | 0.28 ms |
| Create record (8w) | **10,748.3** | 7.92 ms | 5,273.5 | 16.76 ms | 10,505.2 | **1.69 ms** |
| Batch create 20 rows (1w) | **1,801.5** | **10.50 ms** | 273.9 | 26.54 ms | 801.9 | 11.70 ms |

### With `--full-sync`

This is what BafBase does if every write has to be on the disk before the response. Almost all of the time is spent waiting for the disk, so it depends on yours. The other two were not measured in such a mode.

| Workload | BafBase req/s | BafBase p99 |
| --- | ---: | ---: |
| Create record (1w) | 291.7 | 6.60 ms |
| Update record (1w) | 291.8 | 4.35 ms |
| Create record (8w) | 1,156.7 | 14.18 ms |
| Batch create 20 rows (1w) | 247.6 | 8.39 ms |

### Footprint & Bulk Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **23.8 ms** | 215.0 ms *(9.0×)* | 60.8 ms *(2.6×)* |
| Process RSS at end | **76.5 MB** | 106.9 MB | 126.5 MB |
| Binary size | **5.1 MB** | 32.0 MB *(6.3×)* | 82.0 MB *(16.1×)* |

### Takeaways

- **vs PocketBase:** BafBase has **1.5×–6.6× the throughput** across every workload, seeds **9.0× faster**, and ships a **6.3× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase has **1.15×–2.3× the throughput** on 7 of the 8 workloads, and about the same (1.02×) when 8 clients create records at once. It seeds 2.6× faster and has a 16.1× smaller binary.
- **Tail latency:** TrailBase has the lower p99 on 3 of the 8 workloads. The largest gap is creating records with 8 clients, at 1.69 ms against 7.92 ms.
- **Memory:** BafBase uses the least of the three.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Auto-detects pocketbase and trail in PATH (or pass --pocketbase / --trailbase)
python3 bench/compare.py

# The databases are in bench/data; use --dir for another folder on a real disk
python3 bench/compare.py --dir /path/to/folder

# BafBase alone
python3 bench/compare.py --bafbase-only
```

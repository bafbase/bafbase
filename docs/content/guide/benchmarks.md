+++
title = "Benchmarks"
weight = 6
summary = "3-way head-to-head throughput, latency, memory, and binary size comparison: BafBase vs PocketBase 0.40.6 vs TrailBase v0.38.0."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`baf 0.0.38 --optimized --strip`, pure Baf + `emsql v0.0.16`), **PocketBase `0.40.6`** (Go + `modernc.org/sqlite`), and **TrailBase `v0.38.0`** (Rust + Axum + C SQLite 3.55.0) side by side on the same Linux machine (AMD Ryzen 7 7840HS) using:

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
| Point read by ID (8w) | **18,675.6** | **1.86 ms** | 12,291.8 | 2.13 ms | 14,636.3 | 2.07 ms |
| Filtered + sorted list (8w) | **13,162.0** | 2.52 ms | 6,546.3 | 2.29 ms | 10,912.0 | **1.59 ms** |
| List + relation expand (8w) | **12,137.2** | 1.84 ms | 4,389.3 | 3.10 ms | 8,839.8 | **1.69 ms** |
| Auth rule list (8w) | **9,089.8** | **1.64 ms** | 1,793.0 | 6.65 ms | 4,066.4 | 2.99 ms |
| Create record (1w) | **10,207.0** | **0.31 ms** | 2,898.5 | 1.08 ms | 6,014.3 | 0.32 ms |
| Update record (1w) | **10,449.9** | 0.32 ms | 2,236.8 | 3.40 ms | 7,288.4 | **0.28 ms** |
| Create record (8w) | **11,382.8** | 1.82 ms | 5,327.3 | 16.02 ms | 10,412.7 | **1.69 ms** |
| Batch create 20 rows (1w) | **2,603.0** | **2.40 ms** | 287.3 | 19.91 ms | 784.9 | 11.88 ms |

### With `--full-sync`

This is what BafBase does if every write has to be on the disk before the response. Almost all of the time is spent waiting for the disk, so it depends on yours. The other two were not measured in such a mode.

| Workload | BafBase req/s | BafBase p99 |
| --- | ---: | ---: |
| Create record (1w) | 292.5 | 6.50 ms |
| Update record (1w) | 290.8 | 4.21 ms |
| Create record (8w) | 1,151.3 | 14.00 ms |
| Batch create 20 rows (1w) | 247.3 | 8.45 ms |

### Footprint & Bulk Seeding

| Metric | BafBase | PocketBase 0.40.6 | TrailBase v0.38.0 |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **23.5 ms** | 214.0 ms *(9.1×)* | 61.5 ms *(2.6×)* |
| Process RSS at end | **93.5 MB** | 106.9 MB | 118.8 MB |
| Binary size | **5.1 MB** | 32.0 MB *(6.3×)* | 82.0 MB *(16.1×)* |

### Takeaways

- **vs PocketBase:** BafBase has **1.5×–9.1× the throughput** across every workload, seeds **9.1× faster**, and ships a **6.3× smaller binary**.
- **vs TrailBase (Rust + C SQLite):** BafBase has **1.1×–3.3× the throughput** across every workload. The difference is smallest when 8 clients create records at once (1.09×). It seeds 2.6× faster and has a 16.1× smaller binary.
- **Tail latency:** TrailBase has the lower p99 on 4 of the 8 workloads, by 0.04 to 0.93 ms.
- **Memory:** BafBase uses the least of the three, although it wrote the most rows in the same time.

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

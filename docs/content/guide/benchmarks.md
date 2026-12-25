+++
title = "Benchmarks"
weight = 6
summary = "Head-to-head throughput, latency, seed time, and memory comparison against PocketBase 0.40.6."
+++

## Methodology

[`bench/compare.py`](https://github.com/bafbase/bafbase/blob/master/bench/compare.py) benchmarks **BafBase** (`baf build ./cmd/bafbase -O`, 5.9 MB binary) and **PocketBase `0.40.6`** side by side on the same Linux machine using:

- Identical collections (`authors` auth collection + `posts` base collection with indexes and row-level access rules)
- Identical seed data (20 authors, 2,000 posts)
- Persistent HTTP/1.1 keep-alive connections across 8 concurrent reader threads and 1 durable writer thread (3 seconds per workload, `/tmp`)

## Head-to-Head Results

| Workload | BafBase req/s | BafBase p99 | PocketBase req/s | PocketBase p99 | Speedup |
| --- | ---: | ---: | ---: | ---: | ---: |
| Point read by ID (8w) | **15,947.6** | 2.19 ms | 12,013.5 | 2.52 ms | **1.33&times;** |
| Filtered + sorted list (8w) | **8,985.6** | 2.48 ms | 6,245.7 | 3.16 ms | **1.44&times;** |
| List + relation expand (8w) | **6,289.0** | 3.01 ms | 4,234.0 | 3.93 ms | **1.49&times;** |
| Auth rule list (8w) | **5,381.4** | 3.55 ms | 1,717.1 | 7.50 ms | **3.13&times;** |
| Create record (1w) | **8,800.3** | 0.38 ms | 3,992.0 | 0.67 ms | **2.20&times;** |
| Update record (1w) | **8,596.4** | 0.40 ms | 3,157.4 | 0.83 ms | **2.72&times;** |
| Batch create 20 rows (1w) | **1,831.3** | 1.49 ms | 380.5 | 5.24 ms | **4.81&times;** |

### Footprint & Seeding

| Metric | BafBase | PocketBase 0.40.6 | Advantage |
| --- | ---: | ---: | ---: |
| Seed 2,000 posts | **1.02 s** | 2.14 s | **2.10&times; faster** |
| Process RSS at end | **55.9 MB** | 120.1 MB | **2.15&times; less RAM** |

> Note: The Python `http.client` benchmark driver approaches its GIL ceiling around ~16k req/s on concurrent point reads, and BafBase achieved these numbers while writing synchronous request logs to `logs.emsql`.

## Reproduce Locally

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase

# Side-by-side against PocketBase
python3 bench/compare.py --pocketbase $(which pocketbase)

# BafBase alone
python3 bench/compare.py --bafbase-only
```

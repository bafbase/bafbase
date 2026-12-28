# bafbase vs PocketBase vs TrailBase Benchmarks

[compare.py](compare.py) runs **bafbase**, **PocketBase**, and **TrailBase** side by side with identical schemas (`authors` auth users + `posts` with indexes, foreign-key cascade, and row-level read rules), identical seed data, and persistent HTTP/1.1 keep-alive workloads.

## Workloads

1. **Point read by ID** (`8` concurrent workers)
2. **Filtered + sorted list** (`published = true && views >= 5000`, `sort = -views`, `limit = 30`)
3. **List + relation expand** (`expand = author`, `limit = 30`)
4. **Authenticated rule-evaluated list** (`published = true || author = @auth.id`)
5. **Single record create** (`1` worker, then `8`)
6. **Single record update**
7. **Transactional batch create** (20 rows in one atomic batch/bulk request)
8. **Seed time**, **process RSS (MB)**, & **binary size (MB)**

All servers run with their default logging, which is one entry per request. The audit log of `bafbase` is off by default, and stays off here because the other two have no equivalent.

The databases are in `bench/data`, and `--dir` changes that. Use a folder on a real disk: `/tmp` is often in memory, where waiting for the disk takes no time.

By default, no server waits for the disk on every write, so a power loss can undo the latest writes of all three. The write workloads run once more with `bafbase serve --full-sync`, which does wait.

## Running

Build an optimized stripped `bafbase` binary first:

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase
```

Run all detected targets (`pocketbase` and `trail` are auto-detected from `PATH`, or pass `--pocketbase` / `--trailbase`):

```sh
python3 bench/compare.py
```

Run `bafbase` alone:

```sh
python3 bench/compare.py --bafbase-only
```

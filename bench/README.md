# bafbase vs PocketBase Benchmarks

[compare.py](compare.py) runs **bafbase** and **PocketBase** side by side with identical collections (`authors` auth collection + `posts` base collection with indexes and row-level access rules), identical seed data, and persistent HTTP/1.1 keep-alive workloads.

## Workloads

1. **Point read by ID** (`8` concurrent workers)
2. **Filtered + sorted list** (`published = true && views >= 5000`, `sort = -views`, `per_page = 30`)
3. **List + relation expand** (`expand = author`, `per_page = 30`)
4. **Authenticated rule-evaluated list** (`published = true || author = @auth.id`)
5. **Single record create** (durable `emsql` / SQLite WAL commit)
6. **Single record update** (durable commit)
7. **Transactional batch create** (20 rows in one atomic `/batch` request)
8. **Seed time** & **process RSS (MB)**

## Running

Build an optimized `bafbase` binary first:

```sh
baf build ./cmd/bafbase -O -o bafbase
```

Run against PocketBase (if `pocketbase` is in `PATH` or passed via `--pocketbase`):

```sh
python3 bench/compare.py --pocketbase /path/to/pocketbase
```

Run `bafbase` alone:

```sh
python3 bench/compare.py --bafbase-only
```

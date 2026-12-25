#!/usr/bin/env python3
"""
Head-to-head benchmark comparing bafbase vs PocketBase on identical schemas,
seed data, row-level access rules, and HTTP workloads.

Uses only Python 3 standard library (persistent HTTP/1.1 keep-alive connections).

Examples:
  python3 bench/compare.py
  python3 bench/compare.py --pocketbase /path/to/pocketbase
  python3 bench/compare.py --bafbase-only --duration 3
"""

import argparse
import http.client
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse


def read_rss_mb(pid: int) -> float:
    try:
        with open(f"/proc/{pid}/status", "r") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    kb = int(line.split()[1])
                    return kb / 1024.0
    except OSError:
        pass
    return 0.0


def wait_ready(host: str, port: int, path: str, timeout: float = 15.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            conn = http.client.HTTPConnection(host, port, timeout=1.0)
            conn.request("GET", path)
            resp = conn.getresponse()
            resp.read()
            conn.close()
            if resp.status == 200:
                return
        except Exception:
            pass
        time.sleep(0.05)
    raise RuntimeError(f"Server on {host}:{port}{path} did not become ready")


def json_req(host: str, port: int, method: str, path: str, body=None, token: str = ""):
    conn = http.client.HTTPConnection(host, port, timeout=30.0)
    headers = {}
    raw = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        raw = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    conn.request(method, path, body=raw, headers=headers)
    resp = conn.getresponse()
    data = resp.read()
    conn.close()
    if resp.status >= 400:
        raise RuntimeError(f"{method} {path} -> HTTP {resp.status}: {data.decode('utf-8', 'replace')}")
    return json.loads(data.decode("utf-8")) if data else None


class Target:
    name: str
    host: str = "127.0.0.1"
    port: int
    proc: subprocess.Popen
    tmpdir: str
    admin_token: str = ""
    user_token: str = ""
    author_ids: list
    post_ids: list

    def start(self):
        raise NotImplementedError

    def seed(self, num_authors: int, num_posts: int):
        raise NotImplementedError

    def stop(self):
        if getattr(self, "proc", None):
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        if getattr(self, "tmpdir", None):
            shutil.rmtree(self.tmpdir, ignore_errors=True)

    def endpoint_point_read(self, rec_id: str) -> str:
        raise NotImplementedError

    def endpoint_list_filtered(self) -> str:
        raise NotImplementedError

    def endpoint_list_expand(self) -> str:
        raise NotImplementedError

    def endpoint_list_auth_rule(self) -> str:
        raise NotImplementedError

    def endpoint_create(self) -> str:
        raise NotImplementedError

    def endpoint_update(self, rec_id: str) -> str:
        raise NotImplementedError

    def batch_payload(self, author_id: str, count: int) -> tuple:
        raise NotImplementedError


class BafBaseTarget(Target):
    def __init__(self, binary: str, port: int):
        self.name = "bafbase"
        self.binary = binary
        self.port = port
        self.tmpdir = tempfile.mkdtemp(prefix="bench_bafbase_")
        self.author_ids = []
        self.post_ids = []

    def start(self):
        subprocess.run(
            [
                self.binary,
                "admin",
                "upsert",
                "bench@example.com",
                "benchpassword123",
                "--dir",
                self.tmpdir,
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.proc = subprocess.Popen(
            [
                self.binary,
                "serve",
                "--dir",
                self.tmpdir,
                "--addr",
                f"{self.host}:{self.port}",
                "--no-ratelimit",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        wait_ready(self.host, self.port, "/api/v1/health")

    def seed(self, num_authors: int, num_posts: int):
        login_adm = json_req(
            self.host,
            self.port,
            "POST",
            "/api/v1/admin/login",
            {"email": "bench@example.com", "password": "benchpassword123"},
        )
        self.admin_token = login_adm["access_token"]

        json_req(
            self.host,
            self.port,
            "POST",
            "/api/v1/admin/collections",
            {
                "name": "authors",
                "kind": "auth",
                "fields": [
                    {"name": "name", "type": "text", "required": True},
                    {"name": "role", "type": "select", "values": ["admin", "writer"]},
                ],
                "rules": {"list": "", "view": "", "create": "", "update": "id = @auth.id", "delete": None},
            },
            token=self.admin_token,
        )
        json_req(
            self.host,
            self.port,
            "POST",
            "/api/v1/admin/collections",
            {
                "name": "posts",
                "kind": "base",
                "fields": [
                    {"name": "title", "type": "text", "required": True},
                    {"name": "body", "type": "text"},
                    {"name": "views", "type": "int"},
                    {"name": "published", "type": "bool"},
                    {"name": "author", "type": "relation", "target": "authors", "on_delete": "cascade"},
                ],
                "indexes": [
                    {"name": "pub_views", "columns": ["published", "views"]},
                    {"name": "author_idx", "columns": ["author"]},
                ],
                "rules": {
                    "list": "published = true || author = @auth.id",
                    "view": "published = true || author = @auth.id",
                    "create": "",
                    "update": "",
                    "delete": "",
                },
            },
            token=self.admin_token,
        )

        # Create authors
        for i in range(num_authors):
            rec = json_req(
                self.host,
                self.port,
                "POST",
                "/api/v1/c/authors",
                {
                    "email": f"author{i}@bench.dev",
                    "password": "benchpassword123",
                    "name": f"Author {i}",
                    "role": "admin" if i == 0 else "writer",
                },
                token=self.admin_token,
            )
            self.author_ids.append(rec["id"])

        # Login as author 0 for rule-evaluated auth benchmark
        login = json_req(
            self.host,
            self.port,
            "POST",
            "/api/v1/auth/authors/login",
            {"email": "author0@bench.dev", "password": "benchpassword123"},
        )
        self.user_token = login["access_token"]

        # Seed posts in batches of 100
        batch = []
        for i in range(num_posts):
            batch.append(
                {
                    "method": "POST",
                    "collection": "posts",
                    "body": {
                        "title": f"Benchmark Post #{i}",
                        "body": f"Sample content payload for benchmark post number {i}.",
                        "views": (i * 37) % 10000,
                        "published": (i % 5) != 0,  # 80% published, 20% drafts
                        "author": self.author_ids[i % len(self.author_ids)],
                    },
                }
            )
            if len(batch) == 100 or i == num_posts - 1:
                res = json_req(
                    self.host,
                    self.port,
                    "POST",
                    "/api/v1/batch",
                    {"requests": batch},
                    token=self.admin_token,
                )
                for item in res["responses"]:
                    self.post_ids.append(item["body"]["id"])
                batch = []

    def endpoint_point_read(self, rec_id: str) -> str:
        return f"/api/v1/c/posts/{rec_id}"

    def endpoint_list_filtered(self) -> str:
        qs = urllib.parse.urlencode({"page": 1, "per_page": 30, "filter": "published = true && views >= 5000", "sort": "-views"})
        return f"/api/v1/c/posts?{qs}"

    def endpoint_list_expand(self) -> str:
        qs = urllib.parse.urlencode({"page": 1, "per_page": 30, "filter": "published = true", "sort": "-views", "expand": "author"})
        return f"/api/v1/c/posts?{qs}"

    def endpoint_list_auth_rule(self) -> str:
        qs = urllib.parse.urlencode({"page": 1, "per_page": 30, "sort": "-views"})
        return f"/api/v1/c/posts?{qs}"

    def endpoint_create(self) -> str:
        return "/api/v1/c/posts"

    def endpoint_update(self, rec_id: str) -> str:
        return f"/api/v1/c/posts/{rec_id}"

    def batch_payload(self, author_id: str, count: int) -> tuple:
        reqs = [
            {
                "method": "POST",
                "collection": "posts",
                "body": {
                    "title": f"Batch item {i}",
                    "body": "Batch write benchmark payload",
                    "views": i,
                    "published": True,
                    "author": author_id,
                },
            }
            for i in range(count)
        ]
        return "/api/v1/batch", {"requests": reqs}


class PocketBaseTarget(Target):
    def __init__(self, binary: str, port: int):
        self.name = "pocketbase"
        self.binary = binary
        self.port = port
        self.tmpdir = tempfile.mkdtemp(prefix="bench_pocketbase_")
        self.author_ids = []
        self.post_ids = []

    def start(self):
        # Create superuser up front (PocketBase v0.23+)
        subprocess.run(
            [
                self.binary,
                "superuser",
                "upsert",
                "bench@example.com",
                "benchpassword123",
                "--dir",
                self.tmpdir,
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.proc = subprocess.Popen(
            [
                self.binary,
                "serve",
                "--dir",
                self.tmpdir,
                "--http",
                f"{self.host}:{self.port}",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        wait_ready(self.host, self.port, "/api/health")

    def seed(self, num_authors: int, num_posts: int):
        auth = json_req(
            self.host,
            self.port,
            "POST",
            "/api/collections/_superusers/auth-with-password",
            {"identity": "bench@example.com", "password": "benchpassword123"},
        )
        self.admin_token = auth["token"]

        # Enable PocketBase Batch API
        json_req(
            self.host,
            self.port,
            "PATCH",
            "/api/settings",
            {"batch": {"enabled": True, "maxRequests": 100, "timeout": 10}},
            token=self.admin_token,
        )

        authors_col = json_req(
            self.host,
            self.port,
            "POST",
            "/api/collections",
            {
                "name": "authors",
                "type": "auth",
                "fields": [
                    {"name": "name", "type": "text", "required": True},
                    {"name": "role", "type": "select", "values": ["admin", "writer"], "maxSelect": 1},
                ],
                "listRule": "",
                "viewRule": "",
                "createRule": "",
                "updateRule": "id = @request.auth.id",
                "deleteRule": None,
            },
            token=self.admin_token,
        )
        authors_col_id = authors_col["id"]

        json_req(
            self.host,
            self.port,
            "POST",
            "/api/collections",
            {
                "name": "posts",
                "type": "base",
                "fields": [
                    {"name": "title", "type": "text", "required": True},
                    {"name": "body", "type": "text"},
                    {"name": "views", "type": "number"},
                    {"name": "published", "type": "bool"},
                    {
                        "name": "author",
                        "type": "relation",
                        "collectionId": authors_col_id,
                        "maxSelect": 1,
                        "cascadeDelete": True,
                    },
                ],
                "indexes": [
                    "CREATE INDEX idx_posts_pub_views ON posts (published, views)",
                    "CREATE INDEX idx_posts_author ON posts (author)",
                ],
                "listRule": "published = true || author = @request.auth.id",
                "viewRule": "published = true || author = @request.auth.id",
                "createRule": "",
                "updateRule": "",
                "deleteRule": "",
            },
            token=self.admin_token,
        )

        for i in range(num_authors):
            rec = json_req(
                self.host,
                self.port,
                "POST",
                "/api/collections/authors/records",
                {
                    "email": f"author{i}@bench.dev",
                    "password": "benchpassword123",
                    "passwordConfirm": "benchpassword123",
                    "name": f"Author {i}",
                    "role": "admin" if i == 0 else "writer",
                },
                token=self.admin_token,
            )
            self.author_ids.append(rec["id"])

        login = json_req(
            self.host,
            self.port,
            "POST",
            "/api/collections/authors/auth-with-password",
            {"identity": "author0@bench.dev", "password": "benchpassword123"},
        )
        self.user_token = login["token"]

        batch = []
        for i in range(num_posts):
            batch.append(
                {
                    "method": "POST",
                    "url": "/api/collections/posts/records",
                    "body": {
                        "title": f"Benchmark Post #{i}",
                        "body": f"Sample content payload for benchmark post number {i}.",
                        "views": (i * 37) % 10000,
                        "published": (i % 5) != 0,
                        "author": self.author_ids[i % len(self.author_ids)],
                    },
                }
            )
            if len(batch) == 100 or i == num_posts - 1:
                res = json_req(
                    self.host,
                    self.port,
                    "POST",
                    "/api/batch",
                    {"requests": batch},
                    token=self.admin_token,
                )
                for item in res:
                    self.post_ids.append(item["body"]["id"])
                batch = []

    def endpoint_point_read(self, rec_id: str) -> str:
        return f"/api/collections/posts/records/{rec_id}"

    def endpoint_list_filtered(self) -> str:
        qs = urllib.parse.urlencode({"page": 1, "perPage": 30, "filter": "published = true && views >= 5000", "sort": "-views"})
        return f"/api/collections/posts/records?{qs}"

    def endpoint_list_expand(self) -> str:
        qs = urllib.parse.urlencode({"page": 1, "perPage": 30, "filter": "published = true", "sort": "-views", "expand": "author"})
        return f"/api/collections/posts/records?{qs}"

    def endpoint_list_auth_rule(self) -> str:
        qs = urllib.parse.urlencode({"page": 1, "perPage": 30, "sort": "-views"})
        return f"/api/collections/posts/records?{qs}"

    def endpoint_create(self) -> str:
        return "/api/collections/posts/records"

    def endpoint_update(self, rec_id: str) -> str:
        return f"/api/collections/posts/records/{rec_id}"

    def batch_payload(self, author_id: str, count: int) -> tuple:
        reqs = [
            {
                "method": "POST",
                "url": "/api/collections/posts/records",
                "body": {
                    "title": f"Batch item {i}",
                    "body": "Batch write benchmark payload",
                    "views": i,
                    "published": True,
                    "author": author_id,
                },
            }
            for i in range(count)
        ]
        return "/api/batch", {"requests": reqs}


def run_http_bench(host: str, port: int, workers: int, duration: float, req_factory):
    stop_at = time.monotonic() + duration
    latencies = [[] for _ in range(workers)]
    errors = [0] * workers

    def worker(idx: int):
        conn = http.client.HTTPConnection(host, port, timeout=10.0)
        seq = 0
        local_lats = latencies[idx]
        while time.monotonic() < stop_at:
            method, path, body, headers = req_factory(idx, seq)
            seq += 1
            t0 = time.perf_counter()
            try:
                conn.request(method, path, body=body, headers=headers)
                resp = conn.getresponse()
                resp.read()
                if resp.status >= 400:
                    errors[idx] += 1
            except Exception:
                errors[idx] += 1
                try:
                    conn.close()
                except Exception:
                    pass
                conn = http.client.HTTPConnection(host, port, timeout=10.0)
            local_lats.append((time.perf_counter() - t0) * 1000.0)
        try:
            conn.close()
        except Exception:
            pass

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(workers)]
    t_start = time.perf_counter()
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    elapsed = time.perf_counter() - t_start

    all_lats = [x for sub in latencies for x in sub]
    total_errs = sum(errors)
    if not all_lats:
        return {"rps": 0.0, "p50": 0.0, "p99": 0.0, "errors": total_errs}
    all_lats.sort()
    p50 = all_lats[len(all_lats) // 2]
    p99 = all_lats[min(len(all_lats) - 1, int(len(all_lats) * 0.99))]
    return {
        "rps": len(all_lats) / elapsed,
        "p50": p50,
        "p99": p99,
        "errors": total_errs,
    }


def benchmark_target(target: Target, num_authors: int, num_posts: int, duration: float, workers: int):
    target.start()
    try:
        t_seed = time.perf_counter()
        target.seed(num_authors, num_posts)
        seed_sec = time.perf_counter() - t_seed

        # Pick only published post IDs for guest point-read
        pub_ids = [target.post_ids[i] for i in range(len(target.post_ids)) if (i % 5) != 0]
        upd_ids = pub_ids[:200]
        author0 = target.author_ids[0]
        user_hdr = {"Authorization": f"Bearer {target.user_token}"}
        json_hdr = {"Content-Type": "application/json"}
        admin_json_hdr = {"Content-Type": "application/json", "Authorization": f"Bearer {target.admin_token}"}

        workloads = [
            (
                f"Point read by ID ({workers}w)",
                workers,
                lambda idx, seq: ("GET", target.endpoint_point_read(pub_ids[(idx * 97 + seq) % len(pub_ids)]), None, {}),
            ),
            (
                f"Filtered + sorted list ({workers}w)",
                workers,
                lambda idx, seq: ("GET", target.endpoint_list_filtered(), None, {}),
            ),
            (
                f"List + relation expand ({workers}w)",
                workers,
                lambda idx, seq: ("GET", target.endpoint_list_expand(), None, {}),
            ),
            (
                f"Auth rule list ({workers}w)",
                workers,
                lambda idx, seq: ("GET", target.endpoint_list_auth_rule(), None, user_hdr),
            ),
            (
                "Create record (1w)",
                1,
                lambda idx, seq: (
                    "POST",
                    target.endpoint_create(),
                    json.dumps(
                        {
                            "title": f"Bench create {seq}",
                            "body": "Bench write payload",
                            "views": seq,
                            "published": True,
                            "author": author0,
                        }
                    ).encode("utf-8"),
                    json_hdr,
                ),
            ),
            (
                "Update record (1w)",
                1,
                lambda idx, seq: (
                    "PATCH",
                    target.endpoint_update(upd_ids[seq % len(upd_ids)]),
                    json.dumps({"views": seq + 1}).encode("utf-8"),
                    json_hdr,
                ),
            ),
        ]

        batch_path, batch_obj = target.batch_payload(author0, 20)
        batch_bytes = json.dumps(batch_obj).encode("utf-8")
        workloads.append(
            (
                "Batch create 20 rows (1w)",
                1,
                lambda idx, seq: ("POST", batch_path, batch_bytes, admin_json_hdr),
            )
        )

        # Brief warmup
        run_http_bench(target.host, target.port, 2, 0.4, workloads[0][2])

        results = {}
        for label, w_cnt, fn in workloads:
            results[label] = run_http_bench(target.host, target.port, w_cnt, duration, fn)

        rss_mb = read_rss_mb(target.proc.pid)
        return {"seed_sec": seed_sec, "rss_mb": rss_mb, "workloads": results}
    finally:
        target.stop()


def main():
    parser = argparse.ArgumentParser(description="Head-to-head benchmark: bafbase vs PocketBase")
    parser.add_argument("--bafbase", default="./bafbase", help="Path to bafbase binary (default: ./bafbase)")
    parser.add_argument("--pocketbase", default=shutil.which("pocketbase") or "", help="Path to pocketbase binary")
    parser.add_argument("--bafbase-only", action="store_true", help="Run only bafbase")
    parser.add_argument("--authors", type=int, default=20, help="Number of seeded auth authors")
    parser.add_argument("--posts", type=int, default=2000, help="Number of seeded posts")
    parser.add_argument("--workers", type=int, default=8, help="Concurrent reader threads")
    parser.add_argument("--duration", type=float, default=2.5, help="Seconds per workload")
    args = parser.parse_args()

    if not os.path.exists(args.bafbase):
        print(f"bafbase binary not found at {args.bafbase}; build it with: baf build ./cmd/bafbase -O -o bafbase", file=sys.stderr)
        sys.exit(1)

    print(f"Benchmarking with {args.authors} authors, {args.posts} posts, {args.workers} reader threads, {args.duration}s/workload...")

    bb_res = benchmark_target(BafBaseTarget(args.bafbase, 18090), args.authors, args.posts, args.duration, args.workers)
    pb_res = None
    if not args.bafbase_only and args.pocketbase and os.path.exists(args.pocketbase):
        pb_res = benchmark_target(PocketBaseTarget(args.pocketbase, 18091), args.authors, args.posts, args.duration, args.workers)
    elif not args.bafbase_only:
        print("(pocketbase binary not found — running bafbase only; pass --pocketbase /path/to/pocketbase for side-by-side comparison)")

    print()
    if pb_res:
        print(f"{'Workload':<32} | {'bafbase req/s':>14} {'p99 ms':>8} | {'pocketbase req/s':>16} {'p99 ms':>8} | {'speedup':>8}")
        print("-" * 100)
        for name, b in bb_res["workloads"].items():
            p = pb_res["workloads"][name]
            ratio = (b["rps"] / p["rps"]) if p["rps"] > 0 else 0.0
            print(f"{name:<32} | {b['rps']:>14.1f} {b['p99']:>8.2f} | {p['rps']:>16.1f} {p['p99']:>8.2f} | {ratio:>7.2f}x")
        print("-" * 100)
        print(f"Seed {args.posts} posts:  bafbase {bb_res['seed_sec']:.2f}s  |  pocketbase {pb_res['seed_sec']:.2f}s")
        print(f"RSS at end:       bafbase {bb_res['rss_mb']:.1f} MB |  pocketbase {pb_res['rss_mb']:.1f} MB")
    else:
        print(f"{'Workload':<32} | {'bafbase req/s':>14} {'p50 ms':>8} {'p99 ms':>8} {'errs':>6}")
        print("-" * 78)
        for name, b in bb_res["workloads"].items():
            print(f"{name:<32} | {b['rps']:>14.1f} {b['p50']:>8.2f} {b['p99']:>8.2f} {b['errors']:>6}")
        print("-" * 78)
        print(f"Seed {args.posts} posts:  {bb_res['seed_sec']:.2f}s  |  RSS: {bb_res['rss_mb']:.1f} MB")


if __name__ == "__main__":
    main()

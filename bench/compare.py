#!/usr/bin/env python3
"""
Head-to-head benchmark comparing bafbase vs PocketBase vs TrailBase on identical
schemas, seed data, row-level access rules, and HTTP workloads.

Uses only Python 3 standard library (persistent HTTP/1.1 keep-alive connections).

Examples:
  python3 bench/compare.py
  python3 bench/compare.py --pocketbase /path/to/pocketbase --trailbase /path/to/trail
  python3 bench/compare.py --bafbase-only --duration 3
"""

import argparse
import base64
import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid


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


def file_size_mb(path: str) -> float:
    try:
        return os.path.getsize(path) / (1024.0 * 1024.0)
    except OSError:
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


def json_req(host: str, port: int, method: str, path: str, body=None, token: str = "", extra_headers=None):
    conn = http.client.HTTPConnection(host, port, timeout=30.0)
    headers = {}
    raw = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if extra_headers:
        headers.update(extra_headers)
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


def file_system(path: str) -> str:
    """Returns the type of the file system that path is on."""
    path = os.path.realpath(path)
    best, kind = "", "unknown"
    with open("/proc/self/mounts", "r") as f:
        for line in f:
            _, mount, fs = line.split()[:3]
            mount = mount.replace("\\040", " ")
            if (path + "/").startswith(mount.rstrip("/") + "/") and len(mount) >= len(best):
                best, kind = mount, fs
    return kind


class Target:
    name: str
    binary: str
    host: str = "127.0.0.1"
    port: int
    proc: subprocess.Popen
    tmpdir: str
    admin_token: str = ""
    user_token: str = ""
    author_ids: list
    post_ids: list
    writes_only: bool = False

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

    def create_body(self, title: str, body: str, views: int, published: bool, author_id: str) -> dict:
        return {
            "title": title,
            "body": body,
            "views": views,
            "published": published,
            "author": author_id,
        }

    def batch_payload(self, author_id: str, count: int) -> tuple:
        raise NotImplementedError


class BafBaseTarget(Target):
    def __init__(self, binary: str, port: int, full_sync: bool = False):
        self.name = "full-sync" if full_sync else "bafbase"
        self.writes_only = full_sync
        self.flags = ["--full-sync"] if full_sync else []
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
                *self.flags,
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

        login = json_req(
            self.host,
            self.port,
            "POST",
            "/api/v1/auth/authors/login",
            {"email": "author0@bench.dev", "password": "benchpassword123"},
        )
        self.user_token = login["access_token"]

        t_posts = time.perf_counter()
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
                    "/api/v1/batch",
                    {"requests": batch},
                    token=self.admin_token,
                )
                for item in res["responses"]:
                    self.post_ids.append(item["body"]["id"])
                batch = []
        return time.perf_counter() - t_posts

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
                "--migrationsDir",
                os.path.join(self.tmpdir, "migrations"),
                "--automigrate=false",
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

        t_posts = time.perf_counter()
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
        return time.perf_counter() - t_posts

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


class TrailBaseTarget(Target):
    def __init__(self, binary: str, port: int):
        self.name = "trailbase"
        self.binary = binary
        self.port = port
        self.tmpdir = tempfile.mkdtemp(prefix="bench_trailbase_")
        self.author_ids = []
        self.post_ids = []
        self._log_path = os.path.join(self.tmpdir, "trail.log")
        self._log_fp = None
        self.admin_password = ""
        self.admin_csrf = ""

    def start(self):
        mig_dir = os.path.join(self.tmpdir, "migrations", "main")
        os.makedirs(mig_dir, exist_ok=True)
        with open(os.path.join(mig_dir, "U1800000000__bench.sql"), "w") as f:
            f.write(
                """CREATE TABLE authors (
    id    BLOB PRIMARY KEY NOT NULL REFERENCES _user(id) ON DELETE CASCADE,
    email TEXT NOT NULL UNIQUE,
    name  TEXT NOT NULL,
    role  TEXT NOT NULL DEFAULT 'writer'
) STRICT;

CREATE TABLE posts (
    id        BLOB PRIMARY KEY NOT NULL CHECK(is_uuid(id)) DEFAULT (uuid_v7()),
    title     TEXT NOT NULL,
    body      TEXT NOT NULL DEFAULT '',
    views     INTEGER NOT NULL DEFAULT 0,
    published INTEGER NOT NULL DEFAULT 0,
    author    BLOB NOT NULL REFERENCES authors(id) ON DELETE CASCADE
) STRICT;

CREATE INDEX idx_posts_pub_views ON posts (published, views);
CREATE INDEX idx_posts_author ON posts (author);
"""
            )

        with open(os.path.join(self.tmpdir, "config.textproto"), "w") as f:
            f.write(
                """email {}
server {
  application_name: "TrailBase"
  logs_retention_sec: 604800
}
auth {
  auth_token_ttl_sec: 3600
  refresh_token_ttl_sec: 2592000
}
jobs {}
record_apis: [
  {
    name: "authors"
    table_name: "authors"
    acl_world: [CREATE, READ]
    acl_authenticated: [CREATE, READ, UPDATE]
  },
  {
    name: "posts"
    table_name: "posts"
    acl_world: [CREATE, READ, UPDATE, DELETE]
    acl_authenticated: [CREATE, READ, UPDATE, DELETE]
    read_access_rule: "_ROW_.published = 1 OR _ROW_.author = _USER_.id"
    expand: ["author"]
  }
]
"""
            )

        self._log_fp = open(self._log_path, "wb")
        self.proc = subprocess.Popen(
            [
                self.binary,
                "--depot",
                self.tmpdir,
                "run",
                "--address",
                f"{self.host}:{self.port}",
            ],
            stdout=self._log_fp,
            stderr=subprocess.STDOUT,
        )
        wait_ready(self.host, self.port, "/api/healthcheck")

        # Extract generated default admin password from startup log
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            with open(self._log_path, "r", errors="replace") as f:
                m = re.search(r"password:\s*'([^']+)'", f.read())
                if m:
                    self.admin_password = m.group(1)
                    break
            time.sleep(0.05)
        if not self.admin_password:
            raise RuntimeError("Could not extract TrailBase initial admin password from log")

    def stop(self):
        try:
            if self._log_fp:
                self._log_fp.close()
        except Exception:
            pass
        super().stop()

    def seed(self, num_authors: int, num_posts: int):
        adm = json_req(
            self.host,
            self.port,
            "POST",
            "/api/auth/v1/login",
            {"email": "admin@localhost", "password": self.admin_password},
        )
        self.admin_token = adm["auth_token"]
        self.admin_csrf = adm["csrf_token"]

        for i in range(num_authors):
            u = json_req(
                self.host,
                self.port,
                "POST",
                "/api/_admin/user",
                {
                    "email": f"author{i}@bench.dev",
                    "password": "benchpassword123",
                    "verified": True,
                    "admin": False,
                },
                token=self.admin_token,
                extra_headers={"CSRF-Token": self.admin_csrf},
            )
            uid_b64 = base64.urlsafe_b64encode(uuid.UUID(u["id"]).bytes).decode("ascii")
            json_req(
                self.host,
                self.port,
                "POST",
                "/api/records/v1/authors",
                {
                    "id": uid_b64,
                    "email": f"author{i}@bench.dev",
                    "name": f"Author {i}",
                    "role": "admin" if i == 0 else "writer",
                },
                token=self.admin_token,
            )
            self.author_ids.append(uid_b64)

        login = json_req(
            self.host,
            self.port,
            "POST",
            "/api/auth/v1/login",
            {"email": "author0@bench.dev", "password": "benchpassword123"},
        )
        self.user_token = login["auth_token"]

        t_posts = time.perf_counter()
        batch = []
        for i in range(num_posts):
            batch.append(
                {
                    "title": f"Benchmark Post #{i}",
                    "body": f"Sample content payload for benchmark post number {i}.",
                    "views": (i * 37) % 10000,
                    "published": 1 if (i % 5) != 0 else 0,
                    "author": self.author_ids[i % len(self.author_ids)],
                }
            )
            if len(batch) == 100 or i == num_posts - 1:
                res = json_req(
                    self.host,
                    self.port,
                    "POST",
                    "/api/records/v1/posts",
                    batch,
                    token=self.admin_token,
                )
                self.post_ids.extend(res["ids"])
                batch = []
        return time.perf_counter() - t_posts

    def endpoint_point_read(self, rec_id: str) -> str:
        return f"/api/records/v1/posts/{urllib.parse.quote(rec_id, safe='')}"

    def endpoint_list_filtered(self) -> str:
        return "/api/records/v1/posts?limit=30&count=true&filter[published][$eq]=1&filter[views][$gte]=5000&order=-views"

    def endpoint_list_expand(self) -> str:
        return "/api/records/v1/posts?limit=30&count=true&filter[published][$eq]=1&order=-views&expand=author"

    def endpoint_list_auth_rule(self) -> str:
        return "/api/records/v1/posts?limit=30&count=true&order=-views"

    def endpoint_create(self) -> str:
        return "/api/records/v1/posts"

    def endpoint_update(self, rec_id: str) -> str:
        return f"/api/records/v1/posts/{urllib.parse.quote(rec_id, safe='')}"

    def create_body(self, title: str, body: str, views: int, published: bool, author_id: str) -> dict:
        return {
            "title": title,
            "body": body,
            "views": views,
            "published": 1 if published else 0,
            "author": author_id,
        }

    def batch_payload(self, author_id: str, count: int) -> tuple:
        rows = [
            {
                "title": f"Batch item {i}",
                "body": "Batch write benchmark payload",
                "views": i,
                "published": 1,
                "author": author_id,
            }
            for i in range(count)
        ]
        return "/api/records/v1/posts", rows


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
        seed_sec = target.seed(num_authors, num_posts)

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
                        target.create_body(f"Bench create {seq}", "Bench write payload", seq, True, author0)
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

        workloads.append((f"Create record ({workers}w)", workers, workloads[4][2]))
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
        if target.writes_only:
            workloads = workloads[4:]

        results = {}
        for label, w_cnt, fn in workloads:
            results[label] = run_http_bench(target.host, target.port, w_cnt, duration, fn)

        rss_mb = read_rss_mb(target.proc.pid)
        return {
            "name": target.name,
            "binary_mb": file_size_mb(target.binary),
            "seed_sec": seed_sec,
            "rss_mb": rss_mb,
            "workloads": results,
        }
    finally:
        target.stop()


def print_results(all_results: list, num_posts: int):
    print()
    if len(all_results) == 1:
        r = all_results[0]
        print(f"{'Workload':<32} | {r['name'] + ' req/s':>14} {'p50 ms':>8} {'p99 ms':>8} {'errs':>6}")
        print("-" * 78)
        for wl, b in r["workloads"].items():
            print(f"{wl:<32} | {b['rps']:>14.1f} {b['p50']:>8.2f} {b['p99']:>8.2f} {b['errors']:>6}")
        print("-" * 78)
        print(f"Seed {num_posts} posts:  {r['seed_sec'] * 1000:.1f} ms  |  RSS: {r['rss_mb']:.1f} MB  |  Binary: {r['binary_mb']:.1f} MB")
        return

    header = f"{'Workload':<30}"
    for r in all_results:
        header += f" | {r['name'] + ' req/s':>15} {'p99 ms':>7}"
    sep = "-" * len(header)
    print(header)
    print(sep)
    wl_names = list(all_results[0]["workloads"].keys())
    for wl in wl_names:
        row = f"{wl:<30}"
        for r in all_results:
            m = r["workloads"].get(wl)
            if m is None:
                row += f" | {'-':>14}  {'-':>7}"
                continue
            err_mark = "*" if m["errors"] > 0 else ""
            row += f" | {m['rps']:>14.1f}{err_mark:<1} {m['p99']:>7.2f}"
        print(row)
    print(sep)

    def summary_row(label: str, fmt_fn):
        parts = [f"{r['name']} {fmt_fn(r)}" for r in all_results]
        print(f"{label:<18} " + "  |  ".join(parts))

    summary_row(f"Seed {num_posts} posts:", lambda r: f"{r['seed_sec'] * 1000:.1f} ms")
    summary_row("RSS at end:", lambda r: f"{r['rss_mb']:.1f} MB")
    summary_row("Binary size:", lambda r: f"{r['binary_mb']:.1f} MB")
    any_errs = any(m["errors"] > 0 for r in all_results for m in r["workloads"].values())
    if any_errs:
        print("\n(* indicates HTTP errors occurred during that workload)")
        for r in all_results:
            for wl, m in r["workloads"].items():
                if m["errors"] > 0:
                    print(f"  {r['name']} / {wl}: {m['errors']} errors")


def main():
    parser = argparse.ArgumentParser(description="Head-to-head benchmark: bafbase vs PocketBase vs TrailBase")
    parser.add_argument("--bafbase", default="./bafbase", help="Path to bafbase binary (default: ./bafbase)")
    parser.add_argument("--pocketbase", default=shutil.which("pocketbase") or "", help="Path to pocketbase binary")
    parser.add_argument("--trailbase", default=shutil.which("trail") or "", help="Path to trail (TrailBase) binary")
    parser.add_argument("--bafbase-only", action="store_true", help="Run only bafbase")
    parser.add_argument(
        "--dir",
        default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"),
        help="Folder for the databases, which should be on a real disk (default: bench/data)",
    )
    parser.add_argument("--authors", type=int, default=20, help="Number of seeded auth authors")
    parser.add_argument("--posts", type=int, default=2000, help="Number of seeded posts")
    parser.add_argument("--workers", type=int, default=8, help="Concurrent reader threads")
    parser.add_argument("--duration", type=float, default=3.0, help="Seconds per workload")
    args = parser.parse_args()

    if not os.path.exists(args.bafbase):
        print(f"bafbase binary not found at {args.bafbase}; build it with: baf build ./cmd/bafbase -O -o bafbase", file=sys.stderr)
        sys.exit(1)

    os.makedirs(args.dir, exist_ok=True)
    tempfile.tempdir = os.path.abspath(args.dir)
    fs = file_system(args.dir)
    if fs in ("tmpfs", "ramfs"):
        print(f"warning: {args.dir} is in memory, so writes do not wait for a disk", file=sys.stderr)

    targets = [BafBaseTarget(args.bafbase, 18090), BafBaseTarget(args.bafbase, 18093, full_sync=True)]
    if not args.bafbase_only:
        if args.pocketbase and os.path.exists(args.pocketbase):
            targets.append(PocketBaseTarget(args.pocketbase, 18091))
        if args.trailbase and os.path.exists(args.trailbase):
            targets.append(TrailBaseTarget(args.trailbase, 18092))

    names = ", ".join(t.name for t in targets)
    print(f"Benchmarking [{names}] with {args.authors} authors, {args.posts} posts, {args.workers} reader threads, {args.duration}s/workload, data on {fs}...")

    all_results = []
    for t in targets:
        print(f"  Running {t.name}...", flush=True)
        all_results.append(benchmark_target(t, args.authors, args.posts, args.duration, args.workers))

    print_results(all_results, args.posts)


if __name__ == "__main__":
    main()

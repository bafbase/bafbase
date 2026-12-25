# Baf Gaps & Friction Log

Compiler, tooling, and standard-library gaps encountered while building `bafbase` on Baf `0.0.24+`.
Remove entries once addressed in `../baf`.

---

## 1. No `io.limit_reader` in `std/io`
- **Where it hurts:** Bounding HTTP request body reads (`max_json_body_bytes`, upload limits) cleanly without writing a manual chunk loop or reading an unbounded stream into memory.
- **Current workaround:** Local `read_body_limited(r io.Reader, max_bytes i64)` helper in [http.baf](file:///home/travis/Code/bafbase/http.baf).
- **What would help:** `io.limit_reader(r io.Reader, n i64) *io.LimitedReader` in `std/io`.

## 2. No `t.fatal(...)` on `testing.T`
- **Where it hurts:** Setup assertions in tests where continuing after a failed precondition (e.g. failed `open_memory` or failed HTTP response) would dereference `nil` or panic on empty slices.
- **Current workaround:** Local `fail_now(t, msg)` calling `t.error(msg); panic(msg)` in [bafbase.test.baf](file:///home/travis/Code/bafbase/bafbase.test.baf).
- **What would help:** `t.fatal(msg str)` (or `t.fail_now()`) that immediately aborts the current test without a raw panic trace.

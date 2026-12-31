# Pinned DuckDB-Wasm Extensions

Self-hosted, pinned DuckDB v1.1.1 WebAssembly extensions for Local Audit Desk
(`@duckdb/duckdb-wasm` 1.29.0, engine DuckDB v1.1.1, `wasm_eh` build).

| File | Upstream source | Decoded SHA-256 |
| --- | --- | --- |
| `parquet.duckdb_extension.wasm.gz` | `https://extensions.duckdb.org/v1.1.1/wasm_eh/parquet.duckdb_extension.wasm` | `e24fb2953c6a80e32d17fa3921f90f1f05ccbfa40f382e77702c1e6af9b79479` |
| `json.duckdb_extension.wasm.gz` | `https://extensions.duckdb.org/v1.1.1/wasm_eh/json.duckdb_extension.wasm` | `84958e8b52814ff0035dfcb208dbac80d99d30e582c668090879d3b814c571e4` |

These two files are the only extension binaries served by the build. The Local
Audit Desk worker allowlist maps only these exact basenames; arbitrary extension
loading, `INSTALL`, `LOAD`, remote HTTP/S3 reads, and external database access are
blocked by the worker network sandbox and SQL policy. Licenses: DuckDB MIT
(extensions are part of DuckDB). See `THIRD-PARTY-NOTICES.md`.

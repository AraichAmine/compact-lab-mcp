# Support and verification matrix

Compact Lab is tested on Windows and written to be platform-neutral. This file separates **what is verified** from **what has not been exercised yet**, per platform, so issues and upstream reviews start from facts.

## Platform support

| Capability | Windows | Linux | macOS |
| --- | --- | --- | --- |
| MCP stdio server, CLI, `circuit_stats`, `readiness` (artifact mode), `devnet_status` | **Verified** (npm test on this Windows machine, Node 26; Node 20+ supported) | Written cross-platform; run `npm test` on Linux in CI | Written cross-platform; run `npm test` on macOS |
| Compiler discovery | `compact.cmd/.exe/.bat` on `PATH` (ignores `System32\compact.exe`), `compactc.*`, then WSL2; or `COMPACT_LAB_COMPILER` override | `compact` / `compactc` on `PATH`; or override | `compact` / `compactc` on `PATH`; or override |
| Compiling through a real Compact compiler | Through WSL2 (`wsl.exe -- bash -lc …` with `wslpath`) or a wrapper on `COMPACT_LAB_COMPILER`; **not yet run with a real compiler on this dev machine** (no WSL distro) | Expected native (`compact compile`); **not yet run on this machine** | Expected native; **not yet run on this machine** |
| `.cmd`/`.bat` wrapper compilers | Tested (including spaces and `&` in paths) | Not applicable | Not applicable |
| `.js`/`.mjs`/`.cjs` wrapper compilers | Tested (`fake-compact.mjs` test double) | Supported (same mechanism) | Supported (same mechanism) |
| Local devnet with proof server | Not tested (Docker not available on dev machine); `devnet_status` mock-tested | Expected with `midnight-examples` (`npm run env:up`) or the `midnightntwrk/proof-server:9.0.2` Docker image | Expected with `midnight-examples` (`npm run env:up`) or the `midnightntwrk/proof-server:9.0.2` Docker image |

The Compact compiler itself is distributed for Linux and macOS only; on Windows it runs inside WSL2 (or a remote/container wrapper). Compact Lab never invokes the unrelated built-in `C:\Windows\System32\compact.exe` compression tool.

## Verification status of each claim

| Claim | How it is verified | Status |
| --- | --- | --- |
| Manifest integrity (size + SHA-256, missing, mismatch, LFS pointer, unlisted) | Unit/integration tests with the test double; real compiled `leaderboard` artifacts from `midnightntwrk/midnight-examples` (compiler 0.37.0) | **Verified on real artifacts** (12/12 manifest files matched) |
| u64 `maxval` precision in `contract-info.json` types | Real `leaderboard` artifacts (exposed and fixed a rounding bug); regression test | **Verified on real artifacts** |
| `k` / `rows` capture and cache | Tests with `fake-compact.mjs`; format modelled on real `compact` stdout | Verified against test double; **pending real compiler run** |
| Diagnostics parsing (`Exception: file line N char M`, `file:line:col`, ANSI/CRLF/NUL/BOM, dedup) | Fixture tests modelled on real compiler output shapes | Verified against fixtures; **pending real compiler run** |
| Cost gates (`max_k`, `max_prover_bytes`, `fail_on_growth`) | Unit tests on real computed stats + test double builds | Verified on test double |
| `zk-budget.json` interop | Parsing/enforcement tests including stale, undeclared, unknown-`k` and malformed budgets | Verified |
| Stale-build detection (`source_path` / `source_file`) | `mtime` tests with test double builds and touched source files | Verified |
| `compare_designs` verdicts | Tests with test-double builds (different `k`, failures, identical sides) | Verified on test double; **pending real compiler run** |
| `readiness` compound verdict | Tests across compile failure, tampered artifacts, stale source, cost/budget gates, unreachable devnet | Verified on test double + mock devnet |
| `devnet_status` node + indexer | Live probe of Midnight Preview (`rpc.preview.midnight.network`, `indexer.preview.midnight.network`): chain name, block height, peers, sync state | **Verified live** (Preview) |
| `devnet_status` proof server, local devnet, unhealthy/timeout paths | Local mock HTTP servers and refused sockets | Verified against mocks; **pending live Docker devnet** |
| URL redaction (`project_id`, tokens, credentials) | Unit tests across valid/invalid URLs and env defaults | Verified |
| `doctor --self-test` pass path | Test double compile probe | Verified on test double; **pending real compiler run** |
| `doctor --self-test` no-compiler path | Real Windows machine without a compiler (WSL present, no distro; System32 `compact.exe` ignored) | **Verified on real machine** |
| MCP protocol behavior (`tools/list`, `tools/call`, `isError`, stdio cleanliness) | SDK client tests in-process and over a real child process | Verified |
| CLI exit codes (`0` ok, `1` failed, `2` gate/usage) | Subprocess tests for every subcommand | Verified |

## Running the self-test

```bash
node dist/index.js doctor --self-test
```

Paste the `Compact Lab self-test` block into bug reports. Set `COMPACT_LAB_COMPILER` to your compiler executable (or `.cmd`/`.mjs` wrapper) if auto-detection does not find it, and `COMPACT_LAB_WSL_DISTRO` on Windows to select a WSL distro.

## Known limitations

- The compile cache for `k`/`rows` is keyed by the absolute output path and stored in the OS temp directory; artifacts copied from elsewhere still get sizes and integrity checks but `k`/`rows` are omitted (noted explicitly by gates and budgets).
- `devnet_status` performs read-only HTTP probes; it does not start Docker or a devnet.
- Public Preprod/Mainnet endpoints require a Blockfrost `project_id`; the token is redacted from all output.
- MCP transport is local stdio only; there is no hosted/remote HTTP transport.

## Getting help / reporting issues

Include:

1. `node dist/index.js doctor --self-test` output.
2. The exact MCP tool call or CLI command and its `structuredContent` / `--json` output.
3. For Windows: whether you are using WSL2 or a `COMPACT_LAB_COMPILER` wrapper.

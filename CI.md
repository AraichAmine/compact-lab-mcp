# CI and first real-toolchain verification

The repository now contains `.github/workflows/ci.yml`, prepared for a **private** GitHub repository. Nothing has been created on GitHub, committed, or published yet.

## What the workflow runs

| Job | Runner | What it proves |
| --- | --- | --- |
| `test` | `ubuntu-latest`, `windows-latest`, `macos-latest` (Node 22) | TypeScript build + all 61 tests against the `fake-compact.mjs` test double on all three operating systems. |
| `real-toolchain` | `ubuntu-latest` | Installs the **real Compact toolchain 0.37.0** via `midnightntwrk/setup-compact-action` (commit-pinned to the revision used by `midnight-examples`), then runs `doctor --self-test`, a real compile of `examples/hello.compact` with `--compiler-version 0.37.0`, `stats` (manifest integrity, staleness, cache-backed `k`/`rows`), nite-zk budget gates (pass **and** fail-with-exit-2), `check` (readiness), and `compare`. All JSON outputs are uploaded as the `real-toolchain-artifacts` artifact. |
| `live-devnet` | `ubuntu-latest` | Pulls `midnightntwrk/proof-server:9.0.2` (pinned in Midnight docs as of December 2026), waits for its `/health`, and runs `devnet` against the public Preview node + indexer plus the local proof server, asserting 3/3 healthy endpoints. |

Pins are based on the current Midnight docs and `midnight-examples` toolchain table (December 2026): Compact CLI 0.5.3, compiler 0.37.0, language 0.29, runtime 0.22, proof server 9.0.2, Node 22.

## Private-repo setup (run only after you approve)

Local prerequisites already verified on this machine: `git 2.56.1`, `gh 2.106.0` authenticated with `repo` and `workflow` scopes.

```powershell
cd "C:\Users\justg\OneDrive\Documents\Default Project\compact-lab-mcp"

git init -b main
git add .
git status                 # confirm nothing unwanted (node_modules/, dist/, build/ are ignored)
git commit -m "Compact Lab MCP: cross-platform Compact dev-loop MCP server and CLI"

# Create the PRIVATE repo and push (replace the name if you prefer)
gh repo create compact-lab-mcp --private --source . --remote origin --push `
  --description "MCP server and CLI for the Midnight Compact dev loop"
```

GitHub Actions is enabled by default on new repositories. No secrets are required: the workflow uses only the automatic `GITHUB_TOKEN` for `setup-compact-action`.

## Watching the first run

```powershell
gh run list --limit 5
gh run watch
gh run view --log-failed         # logs for failed steps only
gh run download                   # downloads real-toolchain-artifacts and devnet-preview-probe
```

What to look for:

- `test` should be green on all three OSes. Any Linux/macOS-only failure is a real cross-platform bug worth fixing before publishing.
- `real-toolchain` is the **first time the real compiler runs this tool path**. Treat it as a verification experiment, not a formality.
- `live-devnet` is the first live probe of a real proof server.

## If a real-toolchain or live-devnet step fails

1. Download the artifacts: `real-toolchain-artifacts` contains `doctor-selftest.json`, `compile.json`, `stats.json`, the generated pass/fail budgets, `check.json` and `compare.json`. The `doctor --self-test` report is printed in the job log.
2. Likely drift points to check, in order:
   - `k`/`rows` extraction from real compiler stdout (the `+0.37.0` selector itself is confirmed by Midnight docs: `compact compile +0.37.0 [--skip-zk] source target`, same order Compact Lab uses).
   - Real diagnostics wording/format versus the parser fixtures.
   - Compile cache lookup in the `stats` step (`k`/`rows` should be present because the compile ran earlier in the same job; this is asserted).
   - Proof server `/health` response shape/version string.
   - Public Preview availability from GitHub runners.
3. Fix, push, and re-run until all three jobs are green; then update the verification status in `README.md` and `SUPPORT.md` with what the real run showed.

## Before making the repo public or publishing

- [ ] All three jobs green on `main`.
- [ ] `README.md` and `SUPPORT.md` updated from "pending real compiler run" to reflect the CI evidence (including any fixes).
- [ ] `STRATEGY.md` competitive claims re-checked (notably the archived `midnight-local-dev` reference is already updated to `midnight-examples`).
- [ ] Explicit approval for `npm publish` and for any upstream issue/PR on `midnightntwrk/midnight-expert`.

## Running the real-compiler checks locally on Linux/macOS

```bash
curl --proto '=https' --tlsv1.2 -LsSf https://github.com/midnightntwrk/compact/releases/latest/download/compact-installer.sh | sh
# restart shell or: export PATH="$HOME/.local/bin:$PATH"
compact update 0.37.0
compact compile --version

npm ci && npm run build
node dist/index.js doctor --self-test
node dist/index.js compile examples/hello.compact --output-dir build/hello --compiler-version 0.37.0
node dist/index.js stats build/hello --source examples/hello.compact
node dist/index.js check build/hello --source examples/hello.compact --no-devnet
node dist/index.js compare examples/hello.compact examples/hello.compact --skip-zk
```

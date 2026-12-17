# Releasing Compact Lab MCP

The release workflow (`.github/workflows/release.yml`) publishes to npm with
provenance when a `v*` tag is pushed. The MCP Registry listing is published
separately from `server.json`.

## Before the first publish

1. Create or sign in to the npm account that owns the `compact-lab-mcp` package
   name (it was unclaimed as of December 2026):

   ```bash
   npm login
   npm whoami
   ```

2. Make sure the repository is public (GitHub OIDC provenance and the MCP
   Registry namespace both depend on it) and CI is green on `main`:

   ```bash
   gh repo edit Ennyw/compact-lab-mcp --visibility public --accept-visibility-change-consequences
   gh run list --limit 3
   ```

3. Run the pre-release checks locally:

   ```bash
   npm ci
   npm test
   npm pack --dry-run
   ```

4. First publish (from a clean checkout of the tagged commit; local publish is
   used once because a trusted publisher can only be configured after the package
   exists):

   ```bash
   npm publish --access public
   ```

5. On npmjs.com → package `compact-lab-mcp` → Settings → Trusted Publisher, add a
   GitHub Actions publisher with:
   - Organization or user: `Ennyw`
   - Repository: `compact-lab-mcp`
   - Workflow filename: `release.yml`
   - Environment: `npm` (create the same environment in the GitHub repo settings)

   Also enable "Require two-factor authentication or an automation token" as
   appropriate for the account.

6. Publish the MCP Registry listing (requires the repo to be public and the npm
   package to exist):

   ```bash
   # install mcp-publisher from https://github.com/modelcontextprotocol/registry/releases
   mcp-publisher login github
   mcp-publisher validate   # validated locally with v1.8.34 before first publish
   mcp-publisher publish
   ```

   The registry name is `io.github.Ennyw/compact-lab-mcp`.

## Subsequent releases

1. Update the version in `package.json`, `src/version.ts` and `server.json`
   (including `packages[0].version`), and add a `CHANGELOG.md` entry.
2. Run `npm test` (the packaging test checks versions agree and the registry
   description stays ≤100 characters).
3. Commit, tag and push:

   ```bash
   git commit -am "Release v1.0.1"
   git tag v1.0.1
   git push && git push --tags
   ```

4. The `release.yml` workflow runs tests and `npm publish --provenance --access public`.
5. Re-run `mcp-publisher publish` so the registry picks up the new `server.json`
   version.

## Checklist

- [ ] All CI jobs green (tests on Linux/Windows/macOS, real toolchain on
      Linux/macOS, live proof server + Preview probe).
- [ ] `README.md`, `SUPPORT.md`, `CHANGELOG.md` reflect what was verified.
- [ ] `server.json` description ≤100 characters and versions match.
- [ ] No local absolute paths or secrets in tracked files.

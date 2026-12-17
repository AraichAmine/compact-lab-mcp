import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  compileInvocations,
  fakeCompilerPath,
  makeTempDir,
  removeDir,
  writeProjectSource,
} from "./helpers/env.mjs";

const execFileAsync = promisify(execFile);
const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const projectRoot = path.dirname(path.dirname(entry));

const cleanEnv = {
  MIDNIGHT_NODE_URL: "",
  MIDNIGHT_INDEXER_URL: "",
  MIDNIGHT_PROOF_SERVER_URL: "",
  COMPACT_LAB_COMPILER: "",
  COMPACT_LAB_COMPILER_KIND: "",
  COMPACT_LAB_WSL_DISTRO: "",
};

async function runCli(args, { cwd = projectRoot, env = {} } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [entry, ...args], {
      cwd,
      env: { ...process.env, ...cleanEnv, ...env },
      encoding: "utf8",
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return {
      code: typeof error.code === "number" ? error.code : 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    };
  }
}

function fakeEnv(overrides = {}) {
  return { COMPACT_LAB_COMPILER: fakeCompilerPath, FAKE_COMPACT_MODE: "success", ...overrides };
}

test("CLI help lists every subcommand and unknown commands exit 2", async () => {
  const help = await runCli(["help"]);
  assert.equal(help.code, 0);
  assert.equal(help.stderr, "");
  for (const command of ["compile <source>", "stats <outputDir>", "doctor", "devnet"]) {
    assert.ok(help.stdout.includes(command), `help should mention ${command}`);
  }
  assert.match(help.stdout, /--fail-on-growth/);
  assert.match(help.stdout, /Exit codes: 0 success, 1 failure, 2 cost gate violated or usage error/);

  const unknown = await runCli(["frobnicate"]);
  assert.equal(unknown.code, 2);
  assert.equal(unknown.stdout, "");
  assert.match(unknown.stderr, /error: unknown command: frobnicate/);
  assert.match(unknown.stderr, /compact-lab-mcp --help/);
});

test("CLI compile supports text, JSON, flags, and reports failures with the right exit codes", async () => {
  const dir = makeTempDir();
  try {
    const source = writeProjectSource(dir, "contract/hello.compact");
    const log = path.join(dir, "fake.log");

    // JSON + --skip-zk
    const jsonRun = await runCli(
      ["compile", "contract/hello.compact", "--output-dir", "out/a", "--skip-zk", "--json"],
      { cwd: dir, env: fakeEnv({ FAKE_COMPACT_LOG: log }) },
    );
    assert.equal(jsonRun.code, 0, jsonRun.stderr);
    assert.equal(jsonRun.stderr, "");
    const compiled = JSON.parse(jsonRun.stdout);
    assert.equal(compiled.ok, true);
    assert.equal(compiled.outputDir, path.join(dir, "out", "a"));
    assert.equal(compiled.circuits.length, 2);
    assert.equal(compiled.circuits[0].k, 11);
    assert.equal(compiled.circuits[0].rows, 1200);
    assert.equal(compiled.stats.totals.okFiles, 8);
    assert.equal(compiled.stats.totals.proverBytes, 0);
    assert.equal(compiled.compiler.version, "compact 0.5.3 (fake)");
    let calls = compileInvocations(log);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, ["compile", "--skip-zk", source, path.join(dir, "out", "a")]);

    // Text output + --compiler-version (+0.37.0)
    const textRun = await runCli(
      ["compile", "contract/hello.compact", "--output-dir", "out/b", "--compiler-version", "0.37.0"],
      { cwd: dir, env: fakeEnv({ FAKE_COMPACT_LOG: log }) },
    );
    assert.equal(textRun.code, 0, textRun.stderr);
    assert.match(textRun.stdout, /Compilation: ok/);
    assert.match(textRun.stdout, /k=11/);
    assert.match(textRun.stdout, /rows=1200/);
    assert.match(textRun.stdout, /Integrity: manifest 12 ok, 0 mismatched, 0 missing, 0 LFS pointers/);
    calls = compileInvocations(log);
    assert.deepEqual(calls.at(-1).args, ["compile", "+0.37.0", source, path.join(dir, "out", "b")]);

    // Compiler failure: text mode writes the diagnostic report to stderr.
    const failedText = await runCli(["compile", "contract/hello.compact", "--output-dir", "out/c"], {
      cwd: dir,
      env: fakeEnv({ FAKE_COMPACT_MODE: "fail" }),
    });
    assert.equal(failedText.code, 1);
    assert.equal(failedText.stdout, "");
    assert.match(failedText.stderr, /Compilation failed \(exit code 255/);
    assert.match(failedText.stderr, /error: hello\.compact:7:15: potential witness-value disclosure/);

    // Compiler failure: JSON mode prints structured diagnostics on stdout.
    const failedJson = await runCli(["compile", "contract/hello.compact", "--output-dir", "out/d", "--json"], {
      cwd: dir,
      env: fakeEnv({ FAKE_COMPACT_MODE: "fail" }),
    });
    assert.equal(failedJson.code, 1);
    assert.equal(failedJson.stderr, "");
    const failed = JSON.parse(failedJson.stdout);
    assert.equal(failed.ok, false);
    assert.equal(failed.errorCode, "compile_failed");
    assert.equal(failed.exitCode, 255);
    assert.equal(failed.diagnostics[0].file, "hello.compact");
    assert.equal(failed.diagnostics[0].line, 7);
    assert.equal(failed.diagnostics[0].column, 15);

    // Missing source and missing compiler are ordinary failures (exit 1).
    const missingSource = await runCli(["compile", "contract/nope.compact"], { cwd: dir, env: fakeEnv() });
    assert.equal(missingSource.code, 1);
    assert.equal(missingSource.stdout, "");
    assert.match(missingSource.stderr, /Source file not found/);

    const noCompiler = await runCli(["compile", "contract/hello.compact", "--json"], {
      cwd: dir,
      env: { COMPACT_LAB_COMPILER: path.join(dir, "no-such-compiler") },
    });
    assert.equal(noCompiler.code, 1);
    const missing = JSON.parse(noCompiler.stdout);
    assert.equal(missing.ok, false);
    assert.equal(missing.errorCode, "compiler_not_found");
    assert.match(noCompiler.stdout, /COMPACT_LAB_COMPILER does not point to an executable file/);

    // Usage errors are exit 2 and never touch the compiler.
    for (const [args, pattern] of [
      [["compile"], /compile expects exactly one <source> path/],
      [["compile", "a.compact", "--bogus"], /unknown option: --bogus/],
      [["compile", "a.compact", "--skip-zk=yes"], /--skip-zk does not take a value/],
      [["compile", "a.compact", "--timeout-ms", "abc"], /--timeout-ms expects an integer/],
      [["compile", "a.compact", "--timeout-ms", "5"], /--timeout-ms must be between 1000 and 600000/],
      [["compile", "a.compact", "b.compact"], /compile expects exactly one <source> path/],
      [["compile", "a.compact", "--output-dir"], /--output-dir requires a value/],
    ]) {
      const usage = await runCli(args, { cwd: dir, env: fakeEnv() });
      assert.equal(usage.code, 2, `expected exit 2 for ${args.join(" ")}`);
      assert.equal(usage.stdout, "");
      assert.match(usage.stderr, pattern);
    }
  } finally {
    removeDir(dir);
  }
});

test("CLI stats reports artifacts, diffs baselines and enforces cost gates", async () => {
  const dir = makeTempDir();
  try {
    writeProjectSource(dir, "contract/hello.compact");
    const small = await runCli(["compile", "contract/hello.compact", "--output-dir", "out/small", "--json"], {
      cwd: dir,
      env: fakeEnv({ FAKE_COMPACT_MODE: "success" }),
    });
    assert.equal(small.code, 0, small.stderr);
    const big = await runCli(["compile", "contract/hello.compact", "--output-dir", "out/big", "--json"], {
      cwd: dir,
      env: fakeEnv({ FAKE_COMPACT_MODE: "bigger" }),
    });
    assert.equal(big.code, 0, big.stderr);

    // Plain text stats.
    const plain = await runCli(["stats", "out/small"], { cwd: dir });
    assert.equal(plain.code, 0);
    assert.match(plain.stdout, /Circuits \(2\):/);
    assert.match(plain.stdout, /increment\(amount: Uint<65535>\)\s+k=11\s+rows=1200/);
    assert.match(plain.stdout, /Integrity: manifest 12 ok, 0 mismatched, 0 missing, 0 LFS pointers/);
    assert.doesNotMatch(plain.stdout, /Cost gate/);

    // Growth gate fails with exit 2.
    const growth = await runCli(["stats", "out/big", "--baseline", "out/small", "--fail-on-growth"], { cwd: dir });
    assert.equal(growth.code, 2);
    const gateIndex = growth.stdout.indexOf("Cost gate: FAILED (4 violations)");
    assert.ok(gateIndex > 0);
    assert.match(growth.stdout, /increment: changed; k 11 -> 12 \(\+1\); rows 1200 -> 1500 \(\+300\)/);
    assert.match(growth.stdout, /k grew 11 -> 12 \(\+1\)/);
    assert.match(growth.stdout, /prover key grew 2\.0 KB -> 4\.0 KB \(\+2\.0 KB\)/);
    assert.match(growth.stdout, /zkir grew 300 B -> 450 B \(\+150 B\)/);
    assert.match(growth.stdout, /reset: unchanged/);

    // JSON mode includes the gate block and the baseline delta.
    const growthJson = await runCli(
      ["stats", "out/big", "--baseline", "out/small", "--fail-on-growth", "--json"],
      { cwd: dir },
    );
    assert.equal(growthJson.code, 2);
    const parsed = JSON.parse(growthJson.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.gate.ok, false);
    assert.equal(parsed.gate.violations.length, 4);
    assert.ok(parsed.gate.violations.every((violation) => violation.code === "growth"));
    assert.equal(parsed.baseline.unchanged, false);
    const increment = parsed.baseline.circuits.find((circuit) => circuit.name === "increment");
    assert.equal(increment.status, "changed");
    assert.deepEqual(increment.k, { before: 11, after: 12, delta: 1 });
    assert.equal(parsed.gate.thresholds.failOnGrowth, true);

    // Shrinking or equal builds pass.
    const shrink = await runCli(["stats", "out/small", "--baseline", "out/big", "--fail-on-growth"], { cwd: dir });
    assert.equal(shrink.code, 0);
    assert.match(shrink.stdout, /Cost gate: PASSED \(no growth vs baseline\)/);

    // max-k and max-prover-bytes thresholds.
    const maxKFail = await runCli(["stats", "out/small", "--max-k", "10"], { cwd: dir });
    assert.equal(maxKFail.code, 2);
    assert.match(maxKFail.stdout, /Cost gate: FAILED \(1 violation\)/);
    assert.match(maxKFail.stdout, /circuit "increment": k=11 exceeds max-k 10/);

    const thresholdsOk = await runCli(
      ["stats", "out/small", "--max-k", "11", "--max-prover-bytes", "3072", "--json"],
      { cwd: dir },
    );
    assert.equal(thresholdsOk.code, 0);
    const gateOk = JSON.parse(thresholdsOk.stdout).gate;
    assert.deepEqual(gateOk, {
      ok: true,
      thresholds: { maxK: 11, maxProverBytes: 3072, failOnGrowth: false },
      violations: [],
      notes: [],
    });

    const maxProverFail = await runCli(["stats", "out/small", "--max-prover-bytes", "3071"], { cwd: dir });
    assert.equal(maxProverFail.code, 2);
    assert.match(maxProverFail.stdout, /total prover key size 3\.0 KB \(3072 bytes\) exceeds max-prover-bytes 3\.0 KB \(3071 bytes\)/);

    // Missing output / baseline are runtime failures (exit 1).
    const missingOutput = await runCli(["stats", "out/nope"], { cwd: dir });
    assert.equal(missingOutput.code, 1);
    assert.equal(missingOutput.stdout, "");
    assert.match(missingOutput.stderr, /Circuit stats failed: .*does not exist/);

    const missingOutputJson = await runCli(["stats", "out/nope", "--json"], { cwd: dir });
    assert.equal(missingOutputJson.code, 1);
    const missingParsed = JSON.parse(missingOutputJson.stdout);
    assert.equal(missingParsed.ok, false);
    assert.match(missingParsed.error, /does not exist/);

    const missingBaseline = await runCli(
      ["stats", "out/small", "--baseline", "out/missing", "--fail-on-growth"],
      { cwd: dir },
    );
    assert.equal(missingBaseline.code, 1);
    assert.match(missingBaseline.stderr, /Baseline comparison failed/);

    // Usage errors.
    for (const [args, pattern] of [
      [["stats"], /stats expects exactly one <outputDir> path/],
      [["stats", "out/small", "--fail-on-growth"], /--fail-on-growth requires --baseline <dir>/],
      [["stats", "out/small", "--max-k", "abc"], /--max-k expects an integer/],
      [["stats", "out/small", "--max-k", "-1"], /--max-k must be between 0 and 100/],
      [["stats", "out/small", "--max-prover-bytes", "1.5"], /--max-prover-bytes expects an integer/],
      [["stats", "out/small", "--nope"], /unknown option: --nope/],
    ]) {
      const usage = await runCli(args, { cwd: dir });
      assert.equal(usage.code, 2, `expected exit 2 for ${args.join(" ")}`);
      assert.equal(usage.stdout, "");
      assert.match(usage.stderr, pattern);
    }
  } finally {
    removeDir(dir);
  }
});

test("CLI doctor reports compiler availability in text and JSON", async () => {
  const found = await runCli(["doctor"], { env: fakeEnv() });
  assert.equal(found.code, 0);
  assert.match(found.stdout, /Compiler: FOUND \(COMPACT_LAB_COMPILER \(compact\)/);
  assert.match(found.stdout, /Version: compact 0\.5\.3 \(fake\)/);

  const foundJson = await runCli(["doctor", "--json"], { env: fakeEnv() });
  assert.equal(foundJson.code, 0);
  const info = JSON.parse(foundJson.stdout);
  assert.equal(info.ok, true);
  assert.equal(info.compiler.available, true);
  assert.equal(info.compiler.kind, "compact");
  assert.equal(info.compiler.viaEnv, true);
  assert.equal(info.compiler.version, "compact 0.5.3 (fake)");

  const missing = await runCli(["doctor"], { env: { COMPACT_LAB_COMPILER: "/definitely/missing/compact" } });
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /Compiler: NOT FOUND/);
  assert.match(missing.stdout, /COMPACT_LAB_COMPILER does not point to an executable file/);

  const missingJson = await runCli(["doctor", "--json"], { env: { COMPACT_LAB_COMPILER: "/definitely/missing/compact" } });
  assert.equal(missingJson.code, 1);
  const missingInfo = JSON.parse(missingJson.stdout);
  assert.equal(missingInfo.ok, false);
  assert.deepEqual(missingInfo.compiler, { available: false });
  assert.match(missingInfo.hint ?? "", /Fix COMPACT_LAB_COMPILER/);

  const usage = await runCli(["doctor", "extra"]);
  assert.equal(usage.code, 2);
  assert.match(usage.stderr, /doctor takes no positional arguments/);
});

async function startMockStack() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    let body = "";
    for await (const chunk of req) body += chunk;
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/") {
      const parsed = JSON.parse(body || "{}");
      if (parsed.method === "system_chain") return json(200, { jsonrpc: "2.0", id: 1, result: "Midnight Local Test" });
      if (parsed.method === "system_health") {
        return json(200, { jsonrpc: "2.0", id: 1, result: { peers: 1, isSyncing: false } });
      }
      return json(200, { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "nope" } });
    }
    if (url.pathname === "/api/v4/graphql") return json(200, { data: { block: { height: 42 } } });
    if (url.pathname === "/health") return json(200, { status: "ok" });
    if (url.pathname === "/version") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end("7.1.0\n");
    }
    return json(404, { error: "not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((done) => server.close(done));
    },
  };
}

test("CLI devnet probes endpoints from flags, JSON and MIDNIGHT_* environment", async () => {
  const stack = await startMockStack();
  try {
    const args = [
      "devnet",
      "--node-url",
      stack.url,
      "--indexer-url",
      `${stack.url}/api/v4/graphql`,
      "--proof-server-url",
      stack.url,
    ];
    const text = await runCli([...args, "--timeout-ms", "2000"], { env: {} });
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /Devnet: READY \(3\/3 endpoints healthy\)/);
    assert.match(text.stdout, /Chain: Midnight Local Test, block height 42/);
    assert.match(text.stdout, /proof-server\s+ok\s+.*status=ok, version 7\.1\.0/);

    const jsonRun = await runCli([...args, "--json"], { env: {} });
    assert.equal(jsonRun.code, 0);
    const result = JSON.parse(jsonRun.stdout);
    assert.equal(result.ok, true);
    assert.equal(result.chain, "Midnight Local Test");
    assert.equal(result.blockHeight, 42);
    assert.equal(result.proofServerVersion, "7.1.0");
    assert.deepEqual(result.endpoints.map((probe) => probe.name), ["node", "indexer", "proof-server"]);

    // Environment defaults work, and tokens in URLs never reach the output.
    const envRun = await runCli(["devnet", "--json"], {
      env: {
        MIDNIGHT_NODE_URL: stack.url,
        MIDNIGHT_INDEXER_URL: `${stack.url}/api/v4/graphql?project_id=cli-secret-token`,
        MIDNIGHT_PROOF_SERVER_URL: stack.url,
      },
    });
    assert.equal(envRun.code, 0, envRun.stderr);
    const envResult = JSON.parse(envRun.stdout);
    assert.equal(envResult.ok, true);
    assert.doesNotMatch(envRun.stdout, /cli-secret-token/);
    assert.match(envRun.stdout, /project_id=\*{3}/);

    // Unhealthy stack: exit 1, text goes to stdout (the probe itself worked).
    const dead = await runCli(["devnet", "--node-url", "http://127.0.0.1:9", "--indexer-url", "http://127.0.0.1:9/graphql", "--proof-server-url", "http://127.0.0.1:9", "--timeout-ms", "800"], { env: {} });
    assert.equal(dead.code, 1);
    assert.equal(dead.stderr, "");
    assert.match(dead.stdout, /Devnet: NOT READY/);
    assert.match(dead.stdout, /Hint: Not healthy:/);

    const deadJson = await runCli(["devnet", "--node-url", "http://127.0.0.1:9", "--indexer-url", "http://127.0.0.1:9/graphql", "--proof-server-url", "http://127.0.0.1:9", "--timeout-ms", "800", "--json"], { env: {} });
    assert.equal(deadJson.code, 1);
    assert.equal(deadJson.stderr, "");
    const deadResult = JSON.parse(deadJson.stdout);
    assert.equal(deadResult.ok, false);
    assert.equal(deadResult.endpoints.length, 3);
    assert.match(deadResult.hint ?? "", /midnight-examples/);

    // Invalid URL: structured failure on stdout in JSON mode, stderr in text mode.
    const badUrl = await runCli(["devnet", "--node-url", "ftp://example.test"], { env: {} });
    assert.equal(badUrl.code, 1);
    assert.equal(badUrl.stdout, "");
    assert.match(badUrl.stderr, /Devnet status failed: node_url: expected an http:\/\/ or https:\/\/ URL/);

    const badUrlJson = await runCli(["devnet", "--node-url", "ftp://example.test", "--json"], { env: {} });
    assert.equal(badUrlJson.code, 1);
    const badResult = JSON.parse(badUrlJson.stdout);
    assert.equal(badResult.ok, false);
    assert.equal(badResult.error, "node_url: expected an http:// or https:// URL, got ftp://");

    // Usage errors.
    for (const [badArgs, pattern] of [
      [["devnet", "stray"], /devnet takes no positional arguments/],
      [["devnet", "--timeout-ms", "10"], /--timeout-ms must be between 250 and 30000/],
      [["devnet", "--wat"], /unknown option: --wat/],
    ]) {
      const usage = await runCli(badArgs, { env: {} });
      assert.equal(usage.code, 2, `expected exit 2 for ${badArgs.join(" ")}`);
      assert.equal(usage.stdout, "");
      assert.match(usage.stderr, pattern);
    }
  } finally {
    await stack.close();
  }
});

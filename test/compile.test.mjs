import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { compileContract, formatCompileResultText } from "../dist/tools/compile.js";
import { getCircuitStats } from "../dist/tools/stats.js";
import {
  compileInvocations,
  fakeCompilerPath,
  makeTempDir,
  removeDir,
  withEnv,
  writeProjectSource,
} from "./helpers/env.mjs";

test("compileContract compiles with fake compiler, surfaces k/rows, and caches them for circuit_stats", async () => {
  const dir = makeTempDir();
  const log = path.join(dir, "fake-compact.log");
  try {
    const source = writeProjectSource(dir);
    await withEnv(
      { COMPACT_LAB_COMPILER: fakeCompilerPath, FAKE_COMPACT_MODE: "success", FAKE_COMPACT_LOG: log },
      async () => {
        const result = await compileContract({ source_path: "contract/hello.compact", working_dir: dir });
        assert.equal(result.ok, true);
        assert.equal(result.exitCode, 0);
        assert.equal(result.timedOut, false);
        assert.equal(result.errorCode, undefined);
        assert.equal(result.compiler.detected, "COMPACT_LAB_COMPILER (compact)");
        assert.equal(result.compiler.kind, "compact");
        assert.equal(result.compiler.version, "compact 0.5.3 (fake)");
        assert.equal(result.outputDir, path.join(dir, "contract", "managed", "hello"));
        assert.deepEqual(result.circuits, [
          { name: "increment", k: 11, rows: 1200 },
          { name: "reset", k: 8, rows: 200 },
        ]);
        assert.ok(result.stats);
        assert.equal(result.stats.outputDir, result.outputDir);
        assert.equal(result.stats.compiler.version, "0.37.0");
        assert.equal(result.stats.compiler.languageVersion, "0.29.0");
        assert.equal(result.stats.totals.circuits, 2);
        assert.equal(result.stats.totals.okFiles, 12);
        assert.equal(result.stats.totals.mismatchedFiles, 0);
        assert.equal(result.stats.totals.missingFiles, 0);
        assert.equal(result.stats.totals.lfsPointerFiles, 0);
        assert.equal(result.stats.totals.unlistedFiles, 0);
        assert.equal(result.stats.totals.manifestBytes, result.stats.totals.bytesOnDisk);
        assert.equal(result.stats.totals.proverBytes, 2048 + 1024);
        assert.equal(result.stats.totals.verifierBytes, 512 + 256);
        assert.equal(result.stats.totals.zkirBytes, 300 + 120);
        assert.equal(result.stats.totals.bzkirBytes, 80 + 40);
        assert.deepEqual(result.stats.warnings, []);

        const increment = result.stats.circuits.find((circuit) => circuit.name === "increment");
        const reset = result.stats.circuits.find((circuit) => circuit.name === "reset");
        assert.ok(increment);
        assert.ok(reset);
        assert.equal(increment.k, 11);
        assert.equal(increment.rows, 1200);
        assert.deepEqual(increment.arguments, [{ name: "amount", type: "Uint<65535>" }]);
        assert.equal(increment.resultType, "[]");
        assert.equal(increment.artifacts.prover?.status, "ok");
        assert.equal(increment.artifacts.prover?.bytes, 2048);
        assert.equal(increment.bytes.totalBytes, 2048 + 512 + 300 + 80);
        assert.equal(reset.k, 8);
        assert.equal(reset.rows, 200);
        assert.equal(reset.arguments.length, 0);

        const calls = compileInvocations(log);
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].args, ["compile", source, result.outputDir]);

        const text = formatCompileResultText(result);
        assert.match(text, /Compilation: ok/);
        assert.match(text, /k=11/);
        assert.match(text, /rows=1200/);
        assert.match(text, /Integrity: manifest 12 ok, 0 mismatched, 0 missing, 0 LFS pointers/);

        // A later circuit_stats call can read k/rows from the per-output cache.
        const stats = await getCircuitStats({ output_dir: result.outputDir });
        assert.equal(stats.result.ok, true);
        assert.equal(stats.isError, false);
        if (stats.result.ok) {
          assert.equal(stats.result.circuits.find((c) => c.name === "increment")?.k, 11);
          assert.equal(stats.result.circuits.find((c) => c.name === "increment")?.rows, 1200);
        }
      },
    );
  } finally {
    removeDir(dir);
  }
});

test("compileContract forwards --skip-zk and compiler_version, and handles missing keys", async () => {
  const dir = makeTempDir();
  const log = path.join(dir, "fake-compact.log");
  try {
    const source = writeProjectSource(dir, "src/counter.compact");
    await withEnv(
      { COMPACT_LAB_COMPILER: fakeCompilerPath, FAKE_COMPACT_MODE: "success", FAKE_COMPACT_LOG: log },
      async () => {
        const result = await compileContract({
          source_path: "src/counter.compact",
          output_dir: "build/out",
          working_dir: dir,
          skip_zk: true,
          compiler_version: "0.37.0",
        });
        assert.equal(result.ok, true);
        const outputDir = path.join(dir, "build", "out");
        assert.equal(result.outputDir, outputDir);
        assert.deepEqual(compileInvocations(log)[0].args, [
          "compile",
          "+0.37.0",
          "--skip-zk",
          source,
          outputDir,
        ]);
        assert.ok(result.stats);
        assert.equal(result.stats.totals.proverBytes, 0);
        assert.equal(result.stats.totals.verifierBytes, 0);
        assert.equal(result.stats.totals.okFiles, 8);
        assert.equal(result.stats.totals.missingFiles, 0);
        assert.deepEqual(result.stats.warnings, []);
        assert.equal(result.stats.circuits[0].k, 11);
        assert.equal(result.stats.circuits[0].artifacts.prover, undefined);
        const text = formatCompileResultText(result);
        assert.match(text, /prover 0 B/);
        assert.match(text, /Integrity: manifest 8 ok/);
      },
    );
  } finally {
    removeDir(dir);
  }
});

test("compileContract returns structured diagnostics when the compiler fails", async () => {
  const dir = makeTempDir();
  try {
    writeProjectSource(dir, "contract/bad.compact");
    await withEnv({ COMPACT_LAB_COMPILER: fakeCompilerPath, FAKE_COMPACT_MODE: "fail" }, async () => {
      const result = await compileContract({ source_path: "contract/bad.compact", working_dir: dir });
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "compile_failed");
      assert.equal(result.exitCode, 255);
      assert.equal(result.timedOut, false);
      assert.equal(result.stats, undefined);
      assert.equal(result.diagnostics.length, 1);
      const diagnostic = result.diagnostics[0];
      assert.equal(diagnostic.severity, "error");
      assert.equal(diagnostic.file, "bad.compact");
      assert.equal(diagnostic.line, 7);
      assert.equal(diagnostic.column, 15);
      assert.equal(diagnostic.message, "potential witness-value disclosure must be declared but is not:");
      assert.match(diagnostic.detail, /witness value potentially disclosed/);
      assert.match(diagnostic.detail, /ledger operation might disclose the witness value/);
      assert.match(result.rawOutput ?? "", /Exception: bad\.compact line 7 char 15/);

      const text = formatCompileResultText(result);
      assert.match(text, /Compilation failed \(exit code 255/);
      assert.match(text, /error: bad\.compact:7:15: potential witness-value disclosure/);
      assert.match(text, /Raw compiler output:/);

      const stats = await getCircuitStats({ output_dir: result.outputDir });
      assert.equal(stats.isError, true);
      assert.equal(stats.result.ok, false);
    });
  } finally {
    removeDir(dir);
  }
});

test("compileContract reports source and input errors without invoking the compiler", async () => {
  const dir = makeTempDir();
  try {
    await withEnv({ COMPACT_LAB_COMPILER: fakeCompilerPath, FAKE_COMPACT_MODE: "success" }, async () => {
      const missing = await compileContract({ source_path: "contract/missing.compact", working_dir: dir });
      assert.equal(missing.ok, false);
      assert.equal(missing.errorCode, "source_not_found");
      assert.match(formatCompileResultText(missing), /Source file not found/);

      fs.mkdirSync(path.join(dir, "contract"), { recursive: true });
      fs.writeFileSync(path.join(dir, "contract", "notes.txt"), "not compact");
      const wrongExt = await compileContract({ source_path: "contract/notes.txt", working_dir: dir });
      assert.equal(wrongExt.ok, false);
      assert.equal(wrongExt.errorCode, "invalid_input");
      assert.match(wrongExt.error ?? "", /\.compact/);

      const badWorkdir = await compileContract({ source_path: "x.compact", working_dir: path.join(dir, "nope") });
      assert.equal(badWorkdir.ok, false);
      assert.equal(badWorkdir.errorCode, "invalid_input");
    });
  } finally {
    removeDir(dir);
  }
});

test("compileContract reports a clear error for an invalid COMPACT_LAB_COMPILER override", async () => {
  const dir = makeTempDir();
  try {
    writeProjectSource(dir);
    const missingCompiler = path.join(dir, "missing-compact");
    await withEnv({ COMPACT_LAB_COMPILER: missingCompiler }, async () => {
      const result = await compileContract({ source_path: "contract/hello.compact", working_dir: dir });
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "compiler_not_found");
      assert.deepEqual(result.checked, ["COMPACT_LAB_COMPILER"]);
      assert.match(result.hint ?? "", /COMPACT_LAB_COMPILER does not point to an executable file/);
      assert.equal(result.compiler.detected, null);
      const text = formatCompileResultText(result);
      assert.match(text, /Cannot compile: Compact compiler not found\./);
      assert.match(text, /COMPACT_LAB_COMPILER/);
      // No output directory is created when there is no compiler to run.
      assert.equal(fs.existsSync(path.join(dir, "contract", "managed")), false);
    });
  } finally {
    removeDir(dir);
  }
});

test("compileContract enforces the timeout and reports it", async () => {
  const dir = makeTempDir();
  try {
    writeProjectSource(dir);
    await withEnv({ COMPACT_LAB_COMPILER: fakeCompilerPath, FAKE_COMPACT_MODE: "sleep" }, async () => {
      const result = await compileContract({
        source_path: "contract/hello.compact",
        working_dir: dir,
        timeout_ms: 1000,
      });
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "timeout");
      assert.equal(result.timedOut, true);
      assert.ok(result.diagnostics.some((diagnostic) => /timed out after 1000 ms/.test(diagnostic.message)));
      assert.match(formatCompileResultText(result), /timed out/);
    });
  } finally {
    removeDir(dir);
  }
});

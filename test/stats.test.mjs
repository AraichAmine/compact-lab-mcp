import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { computeCircuitStats } from "../dist/lib/stats.js";
import { formatBaselineText, formatStatsText } from "../dist/lib/format.js";
import { compileContract } from "../dist/tools/compile.js";
import { getCircuitStats } from "../dist/tools/stats.js";
import {
  fakeCompilerPath,
  makeTempDir,
  removeDir,
  withEnv,
  writeProjectSource,
} from "./helpers/env.mjs";

async function compileWithFake(dir, outputDir, mode) {
  writeProjectSource(dir);
  return await withEnv(
    { COMPACT_LAB_COMPILER: fakeCompilerPath, FAKE_COMPACT_MODE: mode },
    async () => await compileContract({ source_path: "contract/hello.compact", output_dir: outputDir, working_dir: dir }),
  );
}

test("circuit_stats reports artifact sizes and computes deltas against a baseline", async () => {
  const dir = makeTempDir();
  try {
    const baseCompile = await compileWithFake(dir, "out/base", "success");
    const newCompile = await compileWithFake(dir, "out/new", "bigger");
    assert.equal(baseCompile.ok, true);
    assert.equal(newCompile.ok, true);

    const outcome = await getCircuitStats({
      output_dir: "out/new",
      baseline_dir: "out/base",
      working_dir: dir,
    });
    assert.equal(outcome.isError, false);
    assert.equal(outcome.result.ok, true);
    if (!outcome.result.ok) return;

    const stats = outcome.result;
    assert.equal(stats.compiler.version, "0.37.0");
    assert.equal(stats.totals.proverBytes, 4096 + 1024);
    assert.equal(stats.totals.bytesOnDisk, 4096 + 1024 + 512 + 256 + 450 + 120 + 90 + 40 + stats.totals.contractBytes + stats.totals.compilerBytes);
    assert.equal(stats.totals.manifestBytes, stats.totals.bytesOnDisk);

    const delta = stats.baseline;
    assert.ok(delta);
    assert.equal(delta.unchanged, false);
    assert.equal(delta.baselineDir, path.join(dir, "out", "base"));

    const increment = delta.circuits.find((circuit) => circuit.name === "increment");
    const reset = delta.circuits.find((circuit) => circuit.name === "reset");
    assert.ok(increment);
    assert.ok(reset);
    assert.equal(increment.status, "changed");
    assert.deepEqual(increment.k, { before: 11, after: 12, delta: 1 });
    assert.deepEqual(increment.rows, { before: 1200, after: 1500, delta: 300 });
    assert.deepEqual(increment.proverBytes, { before: 2048, after: 4096, delta: 2048 });
    assert.deepEqual(increment.verifierBytes, { before: 512, after: 512, delta: 0 });
    assert.deepEqual(increment.zkirBytes, { before: 300, after: 450, delta: 150 });
    assert.deepEqual(increment.totalCircuitBytes, { before: 2940, after: 5148, delta: 2208 });

    assert.equal(reset.status, "unchanged");
    assert.deepEqual(reset.k, { before: 8, after: 8, delta: 0 });
    assert.deepEqual(reset.rows, { before: 200, after: 200, delta: 0 });
    assert.deepEqual(reset.proverBytes, { before: 1024, after: 1024, delta: 0 });

    assert.deepEqual(delta.totals.proverBytes, { before: 3072, after: 5120, delta: 2048 });
    assert.deepEqual(delta.totals.verifierBytes, { before: 768, after: 768, delta: 0 });
    assert.deepEqual(delta.totals.zkirBytes, { before: 420, after: 570, delta: 150 });
    assert.deepEqual(delta.totals.bzkirBytes, { before: 120, after: 130, delta: 10 });
    assert.equal(delta.totals.bytesOnDisk.delta, 2208);

    const text = formatStatsText(stats);
    assert.match(text, /increment\(amount: Uint<65535>\)/);
    assert.match(text, /k=12/);
    assert.match(text, /rows=1500/);
    const baselineText = formatBaselineText(delta);
    assert.match(baselineText, /increment: changed/);
    assert.match(baselineText, /k 11 -> 12 \(\+1\)/);
    assert.match(baselineText, /rows 1200 -> 1500 \(\+300\)/);
    assert.match(baselineText, /prover 2\.0 KB -> 4\.0 KB \(\+2\.0 KB\)/);
    assert.match(baselineText, /reset: unchanged/);
    assert.match(outcome.text, /Baseline:/);

    const same = await getCircuitStats({ output_dir: "out/new", baseline_dir: "out/new", working_dir: dir });
    assert.equal(same.result.ok, true);
    if (same.result.ok) {
      assert.equal(same.result.baseline?.unchanged, true);
      assert.match(formatBaselineText(same.result.baseline), /No changes vs baseline/);
    }
  } finally {
    removeDir(dir);
  }
});

test("circuit_stats flags mismatched, missing, LFS-pointer and unlisted artifacts", async () => {
  const dir = makeTempDir();
  try {
    const compiled = await compileWithFake(dir, "out/contract", "success");
    assert.equal(compiled.ok, true);
    const out = compiled.outputDir;

    // 1. Mismatch: change a proving key so its size/hash no longer matches.
    fs.appendFileSync(path.join(out, "keys", "increment.prover"), "tampered");
    // 2. LFS pointer stub instead of the real verifier key.
    fs.writeFileSync(
      path.join(out, "keys", "reset.verifier"),
      "version https://git-lfs.github.com/spec/v1\noid sha256:deadbeef\nsize 256\n",
    );
    // 3. Missing file listed in the manifest.
    fs.rmSync(path.join(out, "zkir", "reset.zkir"));
    // 4. Stale file not listed in the manifest.
    fs.writeFileSync(path.join(out, "keys", "stale.prover"), "stale");

    const stats = await computeCircuitStats(out);
    const byPath = new Map(stats.files.map((file) => [file.path, file]));
    assert.equal(byPath.get("keys/increment.prover")?.status, "mismatch");
    assert.equal(byPath.get("keys/reset.verifier")?.status, "lfs-pointer");
    assert.equal(byPath.get("zkir/reset.zkir")?.status, "missing");
    assert.equal(byPath.get("zkir/reset.zkir")?.bytes, null);
    assert.equal(byPath.get("zkir/reset.zkir")?.expectedBytes, 120);
    assert.equal(byPath.get("keys/stale.prover")?.status, "unlisted");

    assert.equal(stats.totals.mismatchedFiles, 1);
    assert.equal(stats.totals.lfsPointerFiles, 1);
    assert.equal(stats.totals.missingFiles, 1);
    assert.equal(stats.totals.unlistedFiles, 1);
    const warnings = stats.warnings.join("\n");
    assert.match(warnings, /missing on disk: zkir\/reset\.zkir/);
    assert.match(warnings, /Git LFS pointer stubs/);
    assert.match(warnings, /do not match contract-manifest\.json/);
    assert.match(warnings, /not listed in contract-manifest\.json/);

    const reset = stats.circuits.find((circuit) => circuit.name === "reset");
    assert.ok(reset);
    assert.equal(reset.artifacts.verifier?.status, "lfs-pointer");
    assert.equal(reset.artifacts.zkir?.status, "missing");
    assert.equal(reset.artifacts.prover?.status, "ok");
    assert.equal(reset.bytes.zkirBytes, 0);

    const text = formatStatsText(stats);
    assert.match(text, /Integrity: manifest \d+ ok, 1 mismatched, 1 missing, 1 LFS pointer, 1 unlisted/);
  } finally {
    removeDir(dir);
  }
});

test("circuit_stats falls back to scanning directories when the manifest is absent", async () => {
  const dir = makeTempDir();
  try {
    const out = path.join(dir, "legacy");
    fs.mkdirSync(path.join(out, "compiler"), { recursive: true });
    fs.mkdirSync(path.join(out, "contract"), { recursive: true });
    fs.mkdirSync(path.join(out, "keys"), { recursive: true });
    fs.mkdirSync(path.join(out, "zkir"), { recursive: true });
    fs.writeFileSync(path.join(out, "contract", "index.js"), "console.log('hi');\n");
    fs.writeFileSync(path.join(out, "keys", "foo.prover"), "prover-bytes");
    fs.writeFileSync(path.join(out, "keys", "foo.verifier"), "verifier");
    fs.writeFileSync(path.join(out, "zkir", "foo.zkir"), "zkir-data");
    fs.writeFileSync(
      path.join(out, "compiler", "contract-info.json"),
      JSON.stringify({
        "compiler-version": "0.37.0",
        circuits: [
          {
            name: "foo",
            pure: false,
            proof: true,
            arguments: [],
            "result-type": { "type-name": "Tuple", types: [] },
          },
        ],
      }),
    );

    const stats = await computeCircuitStats(out);
    assert.equal(stats.totals.circuits, 1);
    assert.equal(stats.totals.manifestBytes, null);
    assert.match(stats.warnings.join("\n"), /No compiler\/contract-manifest\.json found/);
    const foo = stats.circuits[0];
    assert.ok(foo);
    assert.equal(foo.name, "foo");
    assert.equal(foo.artifacts.prover?.bytes, 12);
    assert.equal(foo.artifacts.prover?.status, "computed");
    assert.equal(foo.artifacts.zkir?.bytes, 9);
    assert.equal(foo.bytes.totalBytes, 12 + 8 + 9);
    assert.equal(foo.k, undefined);
  } finally {
    removeDir(dir);
  }
});

test("circuit_stats preserves large integer maxval values in contract-info types", async () => {
  const dir = makeTempDir();
  try {
    const out = path.join(dir, "out");
    fs.mkdirSync(path.join(out, "compiler"), { recursive: true });
    fs.writeFileSync(
      path.join(out, "compiler", "contract-info.json"),
      `{
        "compiler-version": "0.37.0",
        "circuits": [
          {
            "name": "submitScore",
            "pure": false,
            "proof": true,
            "arguments": [
              { "name": "score", "type": { "type-name": "Uint", "maxval": 18446744073709551615 } },
              { "name": "sk", "type": { "type-name": "Bytes", "length": 32 } }
            ],
            "result-type": { "type-name": "Tuple", "types": [] }
          }
        ]
      }`,
    );

    const stats = await computeCircuitStats(out);
    const circuit = stats.circuits[0];
    assert.ok(circuit);
    assert.deepEqual(circuit.arguments, [
      { name: "score", type: "Uint<18446744073709551615>" },
      { name: "sk", type: "Bytes<32>" },
    ]);
    const text = formatStatsText(stats);
    // The table truncates long signatures, but must never show the rounded
    // IEEE-754 value (18446744073709552000) that plain JSON.parse produces.
    assert.match(text, /submitScore\(score: Uint<18446744073…/);
    assert.doesNotMatch(text, /18446744073709552000/);
    assert.doesNotMatch(JSON.stringify(stats), /18446744073709552000/);
  } finally {
    removeDir(dir);
  }
});

test("circuit_stats derives circuits from artifacts when contract-info.json is missing", async () => {
  const dir = makeTempDir();
  try {
    const compiled = await compileWithFake(dir, "out/contract", "success");
    assert.equal(compiled.ok, true);
    fs.rmSync(path.join(compiled.outputDir, "compiler", "contract-info.json"));

    const stats = await computeCircuitStats(compiled.outputDir);
    assert.deepEqual(
      stats.circuits.map((circuit) => circuit.name).sort(),
      ["increment", "reset"],
    );
    for (const circuit of stats.circuits) {
      assert.equal(circuit.resultType, "unknown");
      assert.equal(circuit.arguments.length, 0);
      assert.equal(circuit.proof, true);
      assert.equal(circuit.k, undefined);
    }
    const warnings = stats.warnings.join("\n");
    assert.match(warnings, /contract-info\.json is missing/);
    assert.match(warnings, /missing on disk: compiler\/contract-info\.json/);
  } finally {
    removeDir(dir);
  }
});

test("circuit_stats returns user-facing failures for missing output or baseline directories", async () => {
  const dir = makeTempDir();
  try {
    const missing = await getCircuitStats({ output_dir: "does-not-exist", working_dir: dir });
    assert.equal(missing.isError, true);
    assert.equal(missing.result.ok, false);
    if (!missing.result.ok) assert.match(missing.result.error, /does not exist/);
    assert.match(missing.text, /Circuit stats failed/);

    const compiled = await compileWithFake(dir, "out/contract", "success");
    assert.equal(compiled.ok, true);
    const badBaseline = await getCircuitStats({
      output_dir: compiled.outputDir,
      baseline_dir: "missing-baseline",
    });
    assert.equal(badBaseline.isError, true);
    assert.equal(badBaseline.result.ok, false);
    if (!badBaseline.result.ok) assert.match(badBaseline.result.error, /Baseline comparison failed/);
  } finally {
    removeDir(dir);
  }
});

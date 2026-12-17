import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCompactLabServer, SERVER_NAME, SERVER_VERSION } from "../dist/server.js";
import {
  fakeCompilerPath,
  makeTempDir,
  removeDir,
  withEnv,
  writeProjectSource,
} from "./helpers/env.mjs";

async function connectClient() {
  const server = createCompactLabServer();
  const client = new Client({ name: "compact-lab-test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { server, client };
}

test("MCP server exposes tools and serves compiler_info, compile_contract, circuit_stats, readiness, compare_designs and devnet_status", async () => {
  const dir = makeTempDir();
  const { server, client } = await connectClient();
  try {
    const listed = await client.listTools();
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      ["circuit_stats", "compare_designs", "compile_contract", "compiler_info", "devnet_status", "readiness"],
    );
    const readinessTool = listed.tools.find((tool) => tool.name === "readiness");
    assert.equal(readinessTool?.inputSchema.properties?.source_path?.type, "string");
    assert.equal(readinessTool?.inputSchema.properties?.check_devnet?.type, "boolean");
    const compareTool = listed.tools.find((tool) => tool.name === "compare_designs");
    assert.equal(compareTool?.inputSchema.properties?.source_a?.type, "string");
    assert.equal(compareTool?.inputSchema.properties?.source_b?.type, "string");
    const infoTool = listed.tools.find((tool) => tool.name === "compiler_info");
    assert.equal(infoTool?.inputSchema.properties?.self_test?.type, "boolean");
    const compileTool = listed.tools.find((tool) => tool.name === "compile_contract");
    assert.ok(compileTool);
    assert.match(compileTool.description ?? "", /\.compact/);
    assert.equal(compileTool.inputSchema.properties?.source_path?.type, "string");
    assert.equal(compileTool.annotations?.readOnlyHint, false);
    const statsTool = listed.tools.find((tool) => tool.name === "circuit_stats");
    assert.equal(statsTool?.annotations?.readOnlyHint, true);
    assert.equal(statsTool?.inputSchema.properties?.max_k?.type, "integer");
    assert.equal(statsTool?.inputSchema.properties?.max_prover_bytes?.type, "integer");
    assert.equal(statsTool?.inputSchema.properties?.fail_on_growth?.type, "boolean");
    const devnetTool = listed.tools.find((tool) => tool.name === "devnet_status");
    assert.equal(devnetTool?.annotations?.readOnlyHint, true);
    assert.match(devnetTool?.description ?? "", /proof server/);
    assert.equal(devnetTool?.inputSchema.properties?.node_url?.type, "string");

    writeProjectSource(dir);
    await withEnv(
      { COMPACT_LAB_COMPILER: fakeCompilerPath, FAKE_COMPACT_MODE: "success" },
      async () => {
        const info = await client.callTool({ name: "compiler_info", arguments: {} });
        assert.ok(!info.isError);
        assert.equal(info.structuredContent?.ok, true);
        assert.equal(info.structuredContent?.compiler?.version, "compact 0.5.3 (fake)");
        assert.equal(info.structuredContent?.compiler?.available, true);
        assert.match(info.content?.[0]?.text ?? "", /Compiler: FOUND/);

        const infoSelf = await client.callTool({ name: "compiler_info", arguments: { self_test: true } });
        assert.ok(!infoSelf.isError);
        assert.equal(infoSelf.structuredContent?.selfTest?.ok, true);
        assert.match(infoSelf.structuredContent?.selfTest?.report ?? "", /result: PASS/);

        const compiled = await client.callTool({
          name: "compile_contract",
          arguments: { source_path: "contract/hello.compact", working_dir: dir, skip_zk: false },
        });
        assert.ok(!compiled.isError);
        assert.equal(compiled.structuredContent?.ok, true);
        assert.equal(compiled.structuredContent?.circuits?.length, 2);
        assert.equal(compiled.structuredContent?.circuits?.[0]?.k, 11);
        assert.equal(compiled.structuredContent?.stats?.totals?.okFiles, 12);
        assert.match(compiled.content?.[0]?.text ?? "", /Compilation: ok/);
        const outputDir = compiled.structuredContent.outputDir;
        assert.equal(typeof outputDir, "string");

        const stats = await client.callTool({
          name: "circuit_stats",
          arguments: { output_dir: outputDir, baseline_dir: outputDir },
        });
        assert.ok(!stats.isError);
        assert.equal(stats.structuredContent?.ok, true);
        assert.equal(stats.structuredContent?.baseline?.unchanged, true);
        assert.equal(stats.structuredContent?.circuits?.[0]?.k, 11);
        assert.match(stats.content?.[0]?.text ?? "", /No changes vs baseline/);

        // Cost gate thresholds are evaluated inside the MCP tool too.
        const gatePass = await client.callTool({
          name: "circuit_stats",
          arguments: {
            output_dir: outputDir,
            baseline_dir: outputDir,
            max_k: 11,
            max_prover_bytes: 3072,
            fail_on_growth: true,
          },
        });
        assert.ok(!gatePass.isError);
        assert.equal(gatePass.structuredContent?.ok, true);
        assert.deepEqual(gatePass.structuredContent?.gate, {
          ok: true,
          thresholds: { maxK: 11, maxProverBytes: 3072, failOnGrowth: true },
          violations: [],
          notes: [],
        });
        assert.match(gatePass.content?.[0]?.text ?? "", /Cost gate: PASSED/);

        const gateFail = await client.callTool({
          name: "circuit_stats",
          arguments: { output_dir: outputDir, max_k: 10 },
        });
        assert.equal(gateFail.isError, true);
        // Stats are still returned alongside the failed gate verdict.
        assert.equal(gateFail.structuredContent?.ok, true);
        assert.equal(gateFail.structuredContent?.gate?.ok, false);
        assert.equal(gateFail.structuredContent?.gate?.violations?.[0]?.code, "max-k");
        assert.match(gateFail.content?.[0]?.text ?? "", /Cost gate: FAILED \(1 violation\)/);

        const missing = await client.callTool({
          name: "circuit_stats",
          arguments: { output_dir: "no-such-dir" },
        });
        assert.equal(missing.isError, true);
        assert.equal(missing.structuredContent?.ok, false);

        // readiness: compound verdict with devnet skipped for a deterministic test.
        const ready = await client.callTool({
          name: "readiness",
          arguments: { output_dir: outputDir, check_devnet: false, max_k: 11 },
        });
        assert.ok(!ready.isError);
        assert.equal(ready.structuredContent?.verdict, "READY");
        assert.equal(ready.structuredContent?.ok, true);
        assert.match(ready.content?.[0]?.text ?? "", /Readiness: READY/);

        const notReady = await client.callTool({
          name: "readiness",
          arguments: { output_dir: outputDir, check_devnet: false, max_k: 10 },
        });
        assert.equal(notReady.isError, true);
        assert.equal(notReady.structuredContent?.verdict, "NOT_READY");
        assert.equal(notReady.structuredContent?.gate?.ok, false);
        assert.match(notReady.content?.[0]?.text ?? "", /Readiness: NOT READY/);

        // compare_designs compiles both sides in temporary directories.
        writeProjectSource(dir, "contract/other.compact");
        const compared = await client.callTool({
          name: "compare_designs",
          arguments: {
            source_a: "contract/hello.compact",
            source_b: "contract/other.compact",
            working_dir: dir,
          },
        });
        assert.ok(!compared.isError);
        assert.equal(compared.structuredContent?.ok, true);
        assert.equal(compared.structuredContent?.verdict?.cheaper, "equal");
        assert.match(compared.content?.[0]?.text ?? "", /No cost difference/);

        // devnet_status is wired through MCP; invalid URLs are structured tool errors.
        const badDevnet = await client.callTool({
          name: "devnet_status",
          arguments: { node_url: "ftp://example.test" },
        });
        assert.equal(badDevnet.isError, true);
        assert.equal(badDevnet.structuredContent?.ok, false);
        assert.match(badDevnet.content?.[0]?.text ?? "", /Devnet status failed: node_url/);

        // A compiler failure is a normal tool result with isError=true and
        // structured diagnostics, not a protocol-level error.
        await withEnv(
          { COMPACT_LAB_COMPILER: fakeCompilerPath, FAKE_COMPACT_MODE: "fail" },
          async () => {
            const failed = await client.callTool({
              name: "compile_contract",
              arguments: { source_path: "contract/hello.compact", working_dir: dir },
            });
            assert.equal(failed.isError, true);
            assert.equal(failed.structuredContent?.ok, false);
            assert.equal(failed.structuredContent?.exitCode, 255);
            assert.equal(failed.structuredContent?.diagnostics?.[0]?.line, 7);
            assert.match(failed.content?.[0]?.text ?? "", /Compilation failed/);
          },
        );
      },
    );
  } finally {
    await client.close();
    await server.close();
    removeDir(dir);
  }
});

test("MCP serverInfo uses the package name and version", async () => {
  const { server, client } = await connectClient();
  try {
    const info = client.getServerVersion();
    assert.equal(info?.name, SERVER_NAME);
    assert.equal(info?.version, SERVER_VERSION);
  } finally {
    await client.close();
    await server.close();
  }
});

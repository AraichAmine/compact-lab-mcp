#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { runCli } from "./cli.js";
import { createCompactLabServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 0) {
    // Any arguments select CLI mode (--help, --version, compile, stats, doctor,
    // devnet). With no arguments the process is an MCP stdio server.
    process.exitCode = await runCli(args);
    return;
  }

  const server = createCompactLabServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout is reserved for JSON-RPC; diagnostics go to stderr only.
  process.stderr.write(`${SERVER_NAME} ${SERVER_VERSION} running on stdio\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`compact-lab-mcp fatal error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});

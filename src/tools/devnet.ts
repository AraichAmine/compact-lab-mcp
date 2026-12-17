import { z } from "zod";
import {
  checkHttpUrl,
  probeDevnet,
  resolveDevnetEndpoints,
  type DevnetStatusFailure,
  type DevnetStatusResult,
  type EndpointProbe,
} from "../lib/devnet.js";

export const devnetStatusInputSchema = {
  node_url: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Midnight node JSON-RPC URL (http/https). Defaults to MIDNIGHT_NODE_URL or http://localhost:9944. " +
        "Tokens in the URL are redacted from output.",
    ),
  indexer_url: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Indexer GraphQL URL. Defaults to MIDNIGHT_INDEXER_URL or http://localhost:8088/api/v4/graphql.",
    ),
  proof_server_url: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Proof server base URL. Defaults to MIDNIGHT_PROOF_SERVER_URL or http://localhost:6300.",
    ),
  timeout_ms: z
    .number()
    .int()
    .min(250)
    .max(30000)
    .optional()
    .describe("Per-request timeout in milliseconds (default 2500)."),
};

export interface DevnetStatusInput {
  node_url?: string;
  indexer_url?: string;
  proof_server_url?: string;
  timeout_ms?: number;
}

export type DevnetStatusOutcome = DevnetStatusResult | DevnetStatusFailure;

function formatProbe(probe: EndpointProbe): string {
  const name = probe.name.padEnd(13);
  if (!probe.reachable) {
    return `  ${name} unreachable (${probe.latencyMs} ms)  ${probe.url} — ${probe.error ?? "no response"}`;
  }
  const state = probe.healthy ? "ok" : "unhealthy";
  const timing = `${probe.latencyMs} ms${probe.statusCode !== undefined ? `, HTTP ${probe.statusCode}` : ""}`;
  const message = probe.healthy ? probe.detail : probe.error;
  return `  ${name} ${state.padEnd(9)} (${timing})  ${probe.url}${message ? ` — ${message}` : ""}`;
}

export function formatDevnetStatusText(result: DevnetStatusOutcome): string {
  if ("error" in result) return `Devnet status failed: ${result.error}`;

  const healthy = result.endpoints.filter((probe) => probe.healthy).length;
  const lines: string[] = [
    `Devnet: ${result.ok ? "READY" : "NOT READY"} (${healthy}/${result.endpoints.length} endpoints healthy)`,
  ];
  if (result.chain) {
    const suffix = result.blockHeight !== undefined ? `, block height ${result.blockHeight}` : "";
    lines.push(`Chain: ${result.chain}${suffix}`);
  } else if (result.blockHeight !== undefined) {
    lines.push(`Block height: ${result.blockHeight}`);
  }
  for (const probe of result.endpoints) lines.push(formatProbe(probe));
  if (result.hint) lines.push(`Hint: ${result.hint}`);
  return lines.join("\n");
}

export async function getDevnetStatus(
  input: DevnetStatusInput,
): Promise<{ result: DevnetStatusOutcome; isError: boolean; text: string }> {
  const endpoints = resolveDevnetEndpoints({
    ...(input.node_url !== undefined ? { node: input.node_url } : {}),
    ...(input.indexer_url !== undefined ? { indexer: input.indexer_url } : {}),
    ...(input.proof_server_url !== undefined ? { proofServer: input.proof_server_url } : {}),
  });

  const checks: Array<[string, string]> = [
    ["node_url", endpoints.node],
    ["indexer_url", endpoints.indexer],
    ["proof_server_url", endpoints.proofServer],
  ];
  for (const [label, value] of checks) {
    const checked = checkHttpUrl(value);
    if (!checked.ok) {
      const failure: DevnetStatusFailure = { ok: false, error: `${label}: ${checked.error}`, endpoints: [] };
      return { result: failure, isError: true, text: formatDevnetStatusText(failure) };
    }
  }

  const result = await probeDevnet({
    endpoints,
    ...(input.timeout_ms !== undefined ? { timeoutMs: input.timeout_ms } : {}),
  });
  return { result, isError: false, text: formatDevnetStatusText(result) };
}

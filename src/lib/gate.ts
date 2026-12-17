import { formatBytes, formatSignedBytes } from "./format.js";
import type { CircuitDelta, CircuitStatsResult, StatsDeltaResult } from "./stats.js";

export interface CostGateOptions {
  /** Upper bound for any circuit's `k`. */
  maxK?: number;
  /** Upper bound for the total size of all prover keys. */
  maxProverBytes?: number;
  /** Fail when a circuit present in both builds gets more expensive. Requires a baseline. */
  failOnGrowth?: boolean;
}

export interface GateViolation {
  code: "missing-baseline" | "max-k" | "max-prover-bytes" | "growth";
  circuit?: string;
  message: string;
}

export interface CostGateResult {
  ok: boolean;
  thresholds: {
    maxK: number | null;
    maxProverBytes: number | null;
    failOnGrowth: boolean;
  };
  violations: GateViolation[];
  notes: string[];
}

function positive(delta: number | null): delta is number {
  return delta !== null && delta > 0;
}

function growthViolations(delta: CircuitDelta): GateViolation[] {
  const violations: GateViolation[] = [];
  const push = (message: string): void => {
    violations.push({ code: "growth", circuit: delta.name, message: `circuit "${delta.name}": ${message}` });
  };

  if (positive(delta.k.delta) && delta.k.before !== null && delta.k.after !== null) {
    push(`k grew ${delta.k.before} -> ${delta.k.after} (+${delta.k.delta})`);
  }
  if (positive(delta.rows.delta) && delta.rows.before !== null && delta.rows.after !== null) {
    push(`rows grew ${delta.rows.before} -> ${delta.rows.after} (+${delta.rows.delta})`);
  }
  if (positive(delta.proverBytes.delta) && delta.proverBytes.before !== null && delta.proverBytes.after !== null) {
    push(
      `prover key grew ${formatBytes(delta.proverBytes.before)} -> ${formatBytes(delta.proverBytes.after)} ` +
        `(${formatSignedBytes(delta.proverBytes.delta)})`,
    );
  }
  if (
    positive(delta.verifierBytes.delta) &&
    delta.verifierBytes.before !== null &&
    delta.verifierBytes.after !== null
  ) {
    push(
      `verifier key grew ${formatBytes(delta.verifierBytes.before)} -> ${formatBytes(delta.verifierBytes.after)} ` +
        `(${formatSignedBytes(delta.verifierBytes.delta)})`,
    );
  }
  if (positive(delta.zkirBytes.delta) && delta.zkirBytes.before !== null && delta.zkirBytes.after !== null) {
    push(
      `zkir grew ${formatBytes(delta.zkirBytes.before)} -> ${formatBytes(delta.zkirBytes.after)} ` +
        `(${formatSignedBytes(delta.zkirBytes.delta)})`,
    );
  }
  // totalCircuitBytes also covers bzkir, which has no per-circuit delta of its own.
  if (
    positive(delta.totalCircuitBytes.delta) &&
    delta.totalCircuitBytes.before !== null &&
    delta.totalCircuitBytes.after !== null &&
    !positive(delta.proverBytes.delta) &&
    !positive(delta.verifierBytes.delta) &&
    !positive(delta.zkirBytes.delta)
  ) {
    push(
      `circuit artifacts grew ${formatBytes(delta.totalCircuitBytes.before)} -> ` +
        `${formatBytes(delta.totalCircuitBytes.after)} (${formatSignedBytes(delta.totalCircuitBytes.delta)})`,
    );
  }
  return violations;
}

/**
 * Evaluate CI-style cost thresholds against computed circuit stats and an
 * optional baseline delta. Pure: no I/O, deterministic output.
 */
export function evaluateCostGate(
  stats: CircuitStatsResult,
  baseline: StatsDeltaResult | undefined,
  options: CostGateOptions,
): CostGateResult {
  const violations: GateViolation[] = [];
  const notes: string[] = [];
  const maxK = options.maxK ?? null;
  const maxProverBytes = options.maxProverBytes ?? null;
  const failOnGrowth = options.failOnGrowth === true;

  if (maxK !== null) {
    const unknown: string[] = [];
    for (const circuit of stats.circuits) {
      if (circuit.k === undefined) {
        unknown.push(circuit.name);
        continue;
      }
      if (circuit.k > maxK) {
        violations.push({
          code: "max-k",
          circuit: circuit.name,
          message: `circuit "${circuit.name}": k=${circuit.k} exceeds max-k ${maxK}`,
        });
      }
    }
    if (unknown.length > 0) {
      notes.push(
        `k is unknown for ${unknown.length} circuit(s) (${unknown.join(", ")}); ` +
          "compile them through Compact Lab to record k/rows, otherwise max-k cannot check them.",
      );
    }
  }

  if (maxProverBytes !== null && stats.totals.proverBytes > maxProverBytes) {
    violations.push({
      code: "max-prover-bytes",
      message:
        `total prover key size ${formatBytes(stats.totals.proverBytes)} (${stats.totals.proverBytes} bytes) ` +
        `exceeds max-prover-bytes ${formatBytes(maxProverBytes)} (${maxProverBytes} bytes)`,
    });
  }

  if (failOnGrowth) {
    if (!baseline) {
      violations.push({
        code: "missing-baseline",
        message: "fail-on-growth requires a baseline directory to compare against",
      });
    } else {
      for (const circuit of baseline.circuits) {
        if (circuit.status === "changed") violations.push(...growthViolations(circuit));
        else if (circuit.status === "added") notes.push(`circuit "${circuit.name}" was added (not counted as growth)`);
        else if (circuit.status === "removed") notes.push(`circuit "${circuit.name}" was removed`);
      }
    }
  }

  return {
    ok: violations.length === 0,
    thresholds: { maxK, maxProverBytes, failOnGrowth },
    violations,
    notes,
  };
}

export function formatCostGateText(gate: CostGateResult): string {
  const lines: string[] = [];
  if (gate.ok) {
    const bits: string[] = [];
    if (gate.thresholds.maxK !== null) bits.push(`max-k ${gate.thresholds.maxK}`);
    if (gate.thresholds.maxProverBytes !== null) bits.push(`max-prover-bytes ${formatBytes(gate.thresholds.maxProverBytes)}`);
    if (gate.thresholds.failOnGrowth) bits.push("no growth vs baseline");
    lines.push(`Cost gate: PASSED${bits.length > 0 ? ` (${bits.join(", ")})` : ""}`);
  } else {
    lines.push(`Cost gate: FAILED (${gate.violations.length} violation${gate.violations.length === 1 ? "" : "s"})`);
    for (const violation of gate.violations) lines.push(`  - ${violation.message}`);
  }
  for (const note of gate.notes) lines.push(`  note: ${note}`);
  return lines.join("\n");
}

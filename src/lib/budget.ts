import type { CircuitStatsResult } from "./stats.js";

/**
 * Interop with the `zk-budget.json` format used by
 * `@nite-framework/nite-zk-profiler` (`nite-zk`):
 *
 *   {
 *     "toolchain": "0.31.x",
 *     "circuits": { "proveMembership": { "maxK": 16 } }
 *   }
 *
 * Compact Lab deliberately does not re-implement nite-zk's cost model: it reads
 * the same declared ceilings and enforces them per circuit.
 */
export interface BudgetCircuit {
  maxK: number;
}

export interface ParsedBudget {
  /** Where the budget came from (path or label), for reports. */
  label: string;
  toolchain?: string;
  circuits: Map<string, BudgetCircuit>;
  warnings: string[];
}

export class BudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetError";
  }
}

export interface BudgetViolation {
  circuit: string;
  maxK: number;
  actualK: number;
  message: string;
}

export interface BudgetGateResult {
  ok: boolean;
  budget: string;
  toolchain: string | null;
  declared: Array<{ circuit: string; maxK: number }>;
  violations: BudgetViolation[];
  notes: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asMaxK(value: unknown): number | undefined {
  const raw =
    typeof value === "number"
      ? value
      : isRecord(value)
        ? (value.maxK ?? value.max_k ?? value.k)
        : undefined;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  if (!Number.isInteger(raw) || raw < 0 || raw > 100) return undefined;
  return raw;
}

/**
 * Parse a nite-zk style budget. Tolerates a bare map of circuit -> maxK (or
 * circuit -> { maxK }) when no top-level `circuits` object is present.
 */
export function parseBudget(raw: string, label = "zk-budget.json"): ParsedBudget {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new BudgetError(
      `${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed)) {
    throw new BudgetError(`${label} must be a JSON object`);
  }

  const warnings: string[] = [];
  const toolchain = typeof parsed.toolchain === "string" ? parsed.toolchain : undefined;
  const source = isRecord(parsed.circuits) ? parsed.circuits : parsed;
  const circuits = new Map<string, BudgetCircuit>();

  for (const [name, value] of Object.entries(source)) {
    if (!isRecord(parsed.circuits) && ["toolchain", "schema", "version", "contracts"].includes(name)) {
      continue;
    }
    const maxK = asMaxK(value);
    if (maxK === undefined) {
      // Skip non-circuit metadata without noise; flag likely circuit entries
      // that declare no usable maxK.
      if (isRecord(value) && ("maxK" in value || "max_k" in value || "k" in value)) {
        warnings.push(`budget entry "${name}" has an invalid maxK (expected an integer 0-100); ignored`);
      }
      continue;
    }
    circuits.set(name, { maxK });
  }

  if (circuits.size === 0) {
    throw new BudgetError(
      `${label} does not declare any circuit ceilings ` +
        `(expected { "circuits": { "<circuit>": { "maxK": <integer> } } })`,
    );
  }

  return {
    label,
    circuits,
    warnings,
    ...(toolchain !== undefined ? { toolchain } : {}),
  };
}

/**
 * Enforce declared per-circuit `maxK` ceilings. Only circuits whose `k` is
 * known can be checked (k/rows come from compiling through Compact Lab, the
 * same limitation nite-zk works around by running zkir itself).
 */
export function evaluateBudget(stats: CircuitStatsResult, budget: ParsedBudget): BudgetGateResult {
  const violations: BudgetViolation[] = [];
  const notes: string[] = [...budget.warnings];
  const statsByName = new Map(stats.circuits.map((circuit) => [circuit.name, circuit]));

  for (const [name, entry] of budget.circuits) {
    const circuit = statsByName.get(name);
    if (!circuit) {
      notes.push(`budget declares circuit "${name}" (maxK ${entry.maxK}) but the contract has no such circuit (stale entry)`);
      continue;
    }
    if (circuit.k === undefined) {
      notes.push(
        `k is unknown for circuit "${name}" (budget maxK ${entry.maxK}); ` +
          "compile through Compact Lab to record k/rows so the budget can check it",
      );
      continue;
    }
    if (circuit.k > entry.maxK) {
      violations.push({
        circuit: name,
        maxK: entry.maxK,
        actualK: circuit.k,
        message: `circuit "${name}": k=${circuit.k} exceeds budget maxK ${entry.maxK}`,
      });
    }
  }

  for (const circuit of stats.circuits) {
    if (!budget.circuits.has(circuit.name)) {
      notes.push(`circuit "${circuit.name}" is not declared in the budget (not enforced)`);
    }
  }

  return {
    ok: violations.length === 0,
    budget: budget.label,
    toolchain: budget.toolchain ?? null,
    declared: [...budget.circuits.entries()].map(([circuit, entry]) => ({ circuit, maxK: entry.maxK })),
    violations,
    notes,
  };
}

export function formatBudgetGateText(gate: BudgetGateResult): string {
  const lines: string[] = [];
  const scope = `${gate.budget}${gate.toolchain ? `, toolchain ${gate.toolchain}` : ""}`;
  if (gate.ok) {
    lines.push(`Budget gate: PASSED (${scope})`);
  } else {
    lines.push(
      `Budget gate: FAILED (${gate.violations.length} violation${gate.violations.length === 1 ? "" : "s"}, ${scope})`,
    );
    for (const violation of gate.violations) lines.push(`  - ${violation.message}`);
  }
  for (const note of gate.notes) lines.push(`  note: ${note}`);
  return lines.join("\n");
}

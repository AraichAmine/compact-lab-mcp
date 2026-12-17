import type { Diagnostic } from "./diagnostics.js";
import type {
  CircuitDelta,
  CircuitStatsResult,
  MetricDelta,
  StatsDeltaResult,
} from "./stats.js";

export function formatBytes(bytes: number): string {
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? "-" : "";
  if (abs < 1024) return `${sign}${abs} B`;
  if (abs < 1024 * 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`;
  if (abs < 1024 * 1024 * 1024) return `${sign}${(abs / (1024 * 1024)).toFixed(2)} MB`;
  return `${sign}${(abs / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatSignedBytes(delta: number): string {
  if (delta === 0) return "0 B";
  return `${delta > 0 ? "+" : ""}${formatBytes(delta)}`;
}

export function formatNumberDelta(delta: number): string {
  if (delta === 0) return "±0";
  return `${delta > 0 ? "+" : ""}${delta}`;
}

export function formatDiagnosticLocation(diagnostic: Diagnostic): string {
  if (!diagnostic.file) return "";
  if (diagnostic.line === undefined) return diagnostic.file;
  const col = diagnostic.column !== undefined ? `:${diagnostic.column}` : "";
  return `${diagnostic.file}:${diagnostic.line}${col}`;
}

export function formatDiagnosticLine(diagnostic: Diagnostic): string {
  const location = formatDiagnosticLocation(diagnostic);
  const where = location ? `${location}: ` : "";
  return `  ${diagnostic.severity}: ${where}${diagnostic.message}`;
}

export function formatDiagnostics(diagnostics: Diagnostic[]): string[] {
  const lines: string[] = [];
  for (const diagnostic of diagnostics) {
    lines.push(formatDiagnosticLine(diagnostic));
    const detail = diagnostic.detail?.trim();
    if (detail) {
      for (const detailLine of detail.split("\n")) {
        lines.push(detailLine.trim() === "" ? "" : `    ${detailLine}`);
      }
    }
  }
  return lines;
}

function circuitSignature(circuit: CircuitStatsResult["circuits"][number]): string {
  if (circuit.arguments.length === 0) return circuit.name;
  const args = circuit.arguments.map((arg) => `${arg.name}: ${arg.type}`).join(", ");
  return `${circuit.name}(${args})`;
}

export function formatStatsText(stats: CircuitStatsResult): string {
  const lines: string[] = [];
  const compilerBits: string[] = [];
  if (stats.compiler.version) compilerBits.push(`compiler ${stats.compiler.version}`);
  if (stats.compiler.languageVersion) compilerBits.push(`language ${stats.compiler.languageVersion}`);
  if (stats.compiler.runtimeVersion) compilerBits.push(`runtime ${stats.compiler.runtimeVersion}`);
  if (stats.manifestVersion) compilerBits.push(`manifest v${stats.manifestVersion}`);
  if (compilerBits.length > 0) lines.push(`Compiler: ${compilerBits.join(", ")}`);
  lines.push(`Output: ${stats.outputDir}`);

  if (stats.circuits.length === 0) {
    lines.push("Circuits: none found in compiled artifacts.");
  } else {
    lines.push(`Circuits (${stats.circuits.length}):`);
    const width = Math.min(
      36,
      Math.max(...stats.circuits.map((circuit) => circuitSignature(circuit).length)),
    );
    for (const circuit of stats.circuits) {
      const signature = circuitSignature(circuit);
      const padded = signature.length > width ? `${signature.slice(0, width - 1)}…` : signature.padEnd(width);
      const bits: string[] = [];
      if (circuit.k !== undefined) bits.push(`k=${circuit.k}`);
      if (circuit.rows !== undefined) bits.push(`rows=${circuit.rows}`);
      bits.push(`prover ${formatBytes(circuit.bytes.proverBytes)}`);
      bits.push(`verifier ${formatBytes(circuit.bytes.verifierBytes)}`);
      bits.push(`zkir ${formatBytes(circuit.bytes.zkirBytes)}`);
      if (circuit.bytes.bzkirBytes > 0) bits.push(`bzkir ${formatBytes(circuit.bytes.bzkirBytes)}`);
      lines.push(`  ${padded}  ${bits.join("  ")}`);
    }
  }

  const t = stats.totals;
  const totalBits = [
    `prover ${formatBytes(t.proverBytes)}`,
    `verifier ${formatBytes(t.verifierBytes)}`,
    `zkir ${formatBytes(t.zkirBytes)}`,
    `contract ${formatBytes(t.contractBytes)}`,
  ];
  if (t.bzkirBytes > 0) totalBits.splice(2, 0, `bzkir ${formatBytes(t.bzkirBytes)}`);
  lines.push(`Totals: ${totalBits.join(", ")}; ${t.files} files, ${formatBytes(t.bytesOnDisk)} on disk`);

  const manifestCount = t.okFiles + t.mismatchedFiles + t.missingFiles + t.lfsPointerFiles;
  if (manifestCount > 0 || t.manifestBytes !== null) {
    const bits = [
      `${t.okFiles} ok`,
      `${t.mismatchedFiles} mismatched`,
      `${t.missingFiles} missing`,
      `${t.lfsPointerFiles} LFS pointer${t.lfsPointerFiles === 1 ? "" : "s"}`,
    ];
    if (t.unlistedFiles > 0) bits.push(`${t.unlistedFiles} unlisted`);
    lines.push(`Integrity: manifest ${bits.join(", ")}`);
  }

  if (stats.warnings.length > 0) {
    lines.push("Warnings:");
    for (const warning of stats.warnings) lines.push(`  - ${warning}`);
  }
  return lines.join("\n");
}

function formatBytesDelta(delta: MetricDelta): string {
  if (delta.before === null || delta.after === null || delta.delta === null) {
    if (delta.after !== null && delta.before === null) return `new: ${formatBytes(delta.after)}`;
    if (delta.before !== null && delta.after === null) return `removed: was ${formatBytes(delta.before)}`;
    return "n/a";
  }
  if (delta.delta === 0) return "0 B";
  return `${formatBytes(delta.before)} -> ${formatBytes(delta.after)} (${formatSignedBytes(delta.delta)})`;
}

function formatCountDelta(delta: MetricDelta): string {
  if (delta.before === null || delta.after === null || delta.delta === null) {
    if (delta.after !== null && delta.before === null) return `new: ${delta.after}`;
    if (delta.before !== null && delta.after === null) return `removed: was ${delta.before}`;
    return "n/a";
  }
  return `${delta.before} -> ${delta.after} (${formatNumberDelta(delta.delta)})`;
}

function formatCircuitDelta(delta: CircuitDelta): string {
  if (delta.status === "unchanged") return `  ${delta.name}: unchanged`;
  const bits: string[] = [];
  if (delta.k.delta !== null && delta.k.delta !== 0) bits.push(`k ${formatCountDelta(delta.k)}`);
  if (delta.rows.delta !== null && delta.rows.delta !== 0) bits.push(`rows ${formatCountDelta(delta.rows)}`);
  if (delta.proverBytes.delta && delta.proverBytes.delta !== 0) {
    bits.push(`prover ${formatBytesDelta(delta.proverBytes)}`);
  }
  if (delta.verifierBytes.delta && delta.verifierBytes.delta !== 0) {
    bits.push(`verifier ${formatBytesDelta(delta.verifierBytes)}`);
  }
  if (delta.zkirBytes.delta && delta.zkirBytes.delta !== 0) {
    bits.push(`zkir ${formatBytesDelta(delta.zkirBytes)}`);
  }
  if (delta.status === "added" || delta.status === "removed") {
    if (delta.totalCircuitBytes.after !== null) {
      bits.push(`total ${formatBytes(delta.totalCircuitBytes.after)}`);
    } else if (delta.totalCircuitBytes.before !== null) {
      bits.push(`was ${formatBytes(delta.totalCircuitBytes.before)}`);
    }
  }
  return `  ${delta.name}: ${delta.status}${bits.length > 0 ? `; ${bits.join("; ")}` : ""}`;
}

export function formatBaselineText(delta: StatsDeltaResult): string {
  const lines: string[] = [];
  lines.push(`Baseline: ${delta.baselineDir}`);
  if (delta.unchanged) {
    lines.push("  No changes vs baseline.");
    return lines.join("\n");
  }
  for (const circuit of delta.circuits) {
    lines.push(formatCircuitDelta(circuit));
  }
  const bits: string[] = [];
  const addBytes = (label: string, metric: MetricDelta): void => {
    if (metric.delta !== null && metric.delta !== 0) bits.push(`${label} ${formatSignedBytes(metric.delta)}`);
  };
  addBytes("prover", delta.totals.proverBytes);
  addBytes("verifier", delta.totals.verifierBytes);
  addBytes("zkir", delta.totals.zkirBytes);
  addBytes("bzkir", delta.totals.bzkirBytes);
  addBytes("contract", delta.totals.contractBytes);
  addBytes("disk", delta.totals.bytesOnDisk);
  lines.push(`Totals delta: ${bits.length > 0 ? bits.join(", ") : "no byte-size changes"}`);
  return lines.join("\n");
}

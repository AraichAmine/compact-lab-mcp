import { cleanOutput } from "./run.js";

export type DiagnosticSeverity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: DiagnosticSeverity;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  detail?: string;
  source?: "stdout" | "stderr";
}

export interface CircuitCompileInfo {
  name: string;
  k?: number;
  rows?: number;
}

export interface ParsedCompilerOutput {
  announcedCircuitCount?: number;
  circuits: CircuitCompileInfo[];
  diagnostics: Diagnostic[];
  otherLines: string[];
}

interface MutableDiagnostic extends Diagnostic {
  detailLines: string[];
}

function severityFromPrefix(prefix: string): DiagnosticSeverity {
  const lower = prefix.toLowerCase();
  if (lower.startsWith("warn")) return "warning";
  if (lower === "note" || lower === "info") return "info";
  return "error";
}

function severityFromWord(word: string): DiagnosticSeverity {
  const lower = word.toLowerCase();
  if (lower.startsWith("warn")) return "warning";
  if (lower === "note" || lower === "info") return "info";
  return "error";
}

function toInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

const PREFIX = "Exception|Error|Fatal error|Warning|Warn|Note";

const RE_PREFIX_LINE_CHAR = new RegExp(
  `^(?<prefix>${PREFIX}):\\s*(?<file>.+?)\\s+line\\s+(?<line>\\d+)\\s+char\\s+(?<col>\\d+):?\\s*(?<message>.*)$`,
  "i",
);

const RE_PREFIX_COLON_LOC = new RegExp(
  `^(?<prefix>${PREFIX}):\\s*(?<file>.+?):(?<line>\\d+):(?<col>\\d+)(?:-(?<endLine>\\d+):(?<endCol>\\d+))?:?\\s*(?<message>.*)$`,
  "i",
);

const RE_FILE_RANGE = new RegExp(
  `^(?<file>.+?):(?<line>\\d+):(?<col>\\d+)-(?<endLine>\\d+):(?<endCol>\\d+):\\s*(?<severity>fatal error|error|warning|warn|note|info):\\s*(?<message>.*)$`,
  "i",
);

const RE_FILE_COL = new RegExp(
  `^(?<file>.+?):(?<line>\\d+):(?<col>\\d+)(?:-(?<endCol>\\d+))?:\\s*(?<severity>fatal error|error|warning|warn|note|info):\\s*(?<message>.*)$`,
  "i",
);

const RE_FILE_LINE = new RegExp(
  `^(?<file>.+?):(?<line>\\d+):\\s*(?<severity>fatal error|error|warning|warn|note|info):\\s*(?<message>.*)$`,
  "i",
);

const RE_GENERIC_PREFIX = new RegExp(`^(?<prefix>${PREFIX}):\\s*(?<message>.*)$`, "i");
const RE_LOWER_ERROR = /^(?<severity>error|warning)(?:\[[^\]]+\])?:\s+(?<message>.+)$/i;

function parseHeader(line: string): Omit<MutableDiagnostic, "source"> | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const make = (
    severity: DiagnosticSeverity,
    message: string,
    loc?: {
      file?: string | undefined;
      line?: string | undefined;
      col?: string | undefined;
      endLine?: string | undefined;
      endCol?: string | undefined;
    },
  ): Omit<MutableDiagnostic, "source"> => {
    const diagnostic: Omit<MutableDiagnostic, "source"> = {
      severity,
      message: message.trim(),
      detailLines: [],
    };
    if (loc?.file) diagnostic.file = loc.file.trim();
    const lineNo = toInt(loc?.line);
    const colNo = toInt(loc?.col);
    const endLine = toInt(loc?.endLine);
    const endCol = toInt(loc?.endCol);
    if (lineNo !== undefined) diagnostic.line = lineNo;
    if (colNo !== undefined) diagnostic.column = colNo;
    if (endLine !== undefined) diagnostic.endLine = endLine;
    if (endCol !== undefined) diagnostic.endColumn = endCol;
    return diagnostic;
  };

  for (const regex of [RE_PREFIX_LINE_CHAR, RE_PREFIX_COLON_LOC]) {
    const match = regex.exec(trimmed);
    if (match?.groups) {
      const severityWord = match.groups["prefix"] ?? "error";
      return make(severityFromPrefix(severityWord), match.groups["message"] ?? "", {
        file: match.groups["file"],
        line: match.groups["line"],
        col: match.groups["col"],
        endLine: match.groups["endLine"],
        endCol: match.groups["endCol"],
      });
    }
  }

  for (const regex of [RE_FILE_RANGE, RE_FILE_COL, RE_FILE_LINE]) {
    const match = regex.exec(trimmed);
    if (match?.groups) {
      return make(severityFromWord(match.groups["severity"] ?? "error"), match.groups["message"] ?? "", {
        file: match.groups["file"],
        line: match.groups["line"],
        col: match.groups["col"],
        endLine: match.groups["endLine"],
        endCol: match.groups["endCol"],
      });
    }
  }

  const generic = RE_GENERIC_PREFIX.exec(trimmed);
  if (generic?.groups) {
    // Avoid treating a bare "Error:" with nothing else as a diagnostic header;
    // the continuation lines will be attached to it instead.
    return make(severityFromPrefix(generic.groups["prefix"] ?? "error"), generic.groups["message"] ?? "");
  }

  const lower = RE_LOWER_ERROR.exec(trimmed);
  if (lower?.groups) {
    return make(severityFromWord(lower.groups["severity"] ?? "error"), lower.groups["message"] ?? "");
  }

  return null;
}

function dedentLines(lines: string[]): string[] {
  const indents = lines
    .filter((line) => line.trim() !== "")
    .map((line) => /^[ \t]*/.exec(line)?.[0].length ?? 0);
  if (indents.length === 0) return lines;
  const indent = Math.min(...indents);
  if (indent <= 0) return lines;
  return lines.map((line) => (line.trim() === "" ? "" : line.slice(indent)));
}

function finalizeDiagnostic(current: MutableDiagnostic | null, source: "stdout" | "stderr"): Diagnostic | null {
  if (!current) return null;
  const detailLines = current.detailLines.map((line) => line.replace(/\s+$/, ""));
  while (detailLines.length > 0 && detailLines[detailLines.length - 1]!.trim() === "") {
    detailLines.pop();
  }
  let message = current.message.trim();
  if (!message) {
    // Formats like `Exception: file line N char M:` carry the message on the
    // next indented line. Promote that line so it is not repeated in `detail`.
    const index = detailLines.findIndex((line) => line.trim() !== "");
    if (index >= 0) {
      message = detailLines[index]!.trim();
      detailLines.splice(index, 1);
    } else {
      message = "(no error message)";
    }
  }
  const detail = detailLines.length > 0 ? dedentLines(detailLines).join("\n").trim() : "";
  const { detailLines: _ignored, ...rest } = current;
  void _ignored;
  return {
    ...rest,
    message,
    ...(detail ? { detail } : {}),
    source,
  };
}

function parseStream(text: string, source: "stdout" | "stderr"): ParsedCompilerOutput {
  const cleaned = cleanOutput(text);
  const result: ParsedCompilerOutput = {
    circuits: [],
    diagnostics: [],
    otherLines: [],
  };
  if (!cleaned.trim()) return result;

  let current: MutableDiagnostic | null = null;
  const flush = () => {
    const finished = finalizeDiagnostic(current, source);
    if (finished) result.diagnostics.push(finished);
    current = null;
  };

  for (const line of cleaned.split("\n")) {
    const compilingMatch = /^\s*Compiling\s+(\d+)\s+circuits?\b/i.exec(line);
    if (compilingMatch) {
      flush();
      result.announcedCircuitCount = Number.parseInt(compilingMatch[1]!, 10);
      continue;
    }

    const circuitMatch = /^\s*circuit\s+"?([^"\s(]+)"?\s*\(k=(\d+),\s*rows=(\d+)\)/i.exec(line);
    if (circuitMatch) {
      flush();
      const circuit: CircuitCompileInfo = {
        name: circuitMatch[1]!,
        k: Number.parseInt(circuitMatch[2]!, 10),
        rows: Number.parseInt(circuitMatch[3]!, 10),
      };
      const existing = result.circuits.find((item) => item.name === circuit.name);
      if (existing) Object.assign(existing, circuit);
      else result.circuits.push(circuit);
      continue;
    }

    const header = parseHeader(line);
    if (header) {
      flush();
      current = { ...header, source };
      continue;
    }

    if (/^Overall progress\b/i.test(line.trim())) {
      flush();
      if (line.trim()) result.otherLines.push(line.trim());
      continue;
    }

    if (current) {
      current.detailLines.push(line);
    } else if (line.trim() !== "") {
      result.otherLines.push(line.trim());
    }
  }
  flush();
  return result;
}

function diagnosticKey(diagnostic: Diagnostic): string {
  return [
    diagnostic.severity,
    diagnostic.file ?? "",
    diagnostic.line ?? "",
    diagnostic.column ?? "",
    diagnostic.message,
  ].join("\u0000");
}

/**
 * Parse compiler stdout and stderr into structured circuits and diagnostics.
 * Both streams are inspected because different toolchain versions split their
 * output differently.
 */
export function parseCompilerOutput(stdout: string, stderr: string): ParsedCompilerOutput {
  const out = parseStream(stdout, "stdout");
  const err = parseStream(stderr, "stderr");

  const merged: ParsedCompilerOutput = {
    circuits: [...out.circuits],
    diagnostics: [...out.diagnostics, ...err.diagnostics],
    otherLines: [...out.otherLines, ...err.otherLines],
  };
  if (out.announcedCircuitCount !== undefined) {
    merged.announcedCircuitCount = out.announcedCircuitCount;
  } else if (err.announcedCircuitCount !== undefined) {
    merged.announcedCircuitCount = err.announcedCircuitCount;
  }

  for (const circuit of err.circuits) {
    const existing = merged.circuits.find((item) => item.name === circuit.name);
    if (existing) Object.assign(existing, circuit);
    else merged.circuits.push(circuit);
  }

  const seen = new Map<string, Diagnostic>();
  for (const diagnostic of merged.diagnostics) {
    const key = diagnosticKey(diagnostic);
    const previous = seen.get(key);
    if (!previous) {
      seen.set(key, diagnostic);
      continue;
    }
    // Prefer the copy that carries more detail.
    if ((diagnostic.detail?.length ?? 0) > (previous.detail?.length ?? 0)) {
      seen.set(key, diagnostic);
    }
  }
  // Preserve first-seen order while using the chosen copies.
  const ordered: Diagnostic[] = [];
  const emitted = new Set<string>();
  for (const diagnostic of merged.diagnostics) {
    const key = diagnosticKey(diagnostic);
    if (emitted.has(key)) continue;
    emitted.add(key);
    const chosen = seen.get(key);
    if (chosen) ordered.push(chosen);
  }
  merged.diagnostics = ordered;

  return merged;
}

export function fallbackDiagnostic(output: string, label = "Compilation failed"): Diagnostic {
  const cleaned = cleanOutput(output).trim();
  const firstLine = cleaned.split("\n").map((line) => line.trim()).find(Boolean);
  return {
    severity: "error",
    message: firstLine ? `${label}: ${firstLine}` : label,
    ...(cleaned ? { detail: cleaned } : {}),
  };
}

export interface OutputTruncationInfo {
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

export function combineRawOutput(
  stdout: string,
  stderr: string,
  info: OutputTruncationInfo,
): { raw: string; truncated: boolean } {
  const out = cleanOutput(stdout).trimEnd();
  const err = cleanOutput(stderr).trimEnd();
  const parts: string[] = [];
  if (out) parts.push(out);
  if (err) parts.push(`[stderr]\n${err}`);
  return {
    raw: parts.join("\n"),
    truncated: info.stdoutTruncated || info.stderrTruncated,
  };
}

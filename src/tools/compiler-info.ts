import { z } from "zod";
import {
  describeCompiler,
  getCompilerVersion,
  resolveCompiler,
  type CompilerKind,
  type WslInfo,
} from "../lib/compiler.js";
import { runSelfTest, type SelfTestResult } from "./selftest.js";

export const compilerInfoInputSchema = {
  self_test: z
    .boolean()
    .optional()
    .describe(
      "When true, also compile a tiny generated .compact probe with --skip-zk and verify its artifacts, " +
        "so the result proves end-to-end compiler execution (not just that a binary was found).",
    ),
};

export interface CompilerInfoInput {
  self_test?: boolean;
}

export interface CompilerInfoResult {
  ok: boolean;
  platform: NodeJS.Platform;
  arch: string;
  nodeVersion: string;
  compiler: {
    available: true;
    kind: CompilerKind;
    detected: string;
    command: string;
    label: string;
    viaEnv: boolean;
    wslDistro?: string;
    version?: string;
    versionError?: string;
  } | {
    available: false;
  };
  checked: string[];
  windows: {
    compactExeCollision: boolean;
    wsl: WslInfo;
  };
  environment: {
    COMPACT_LAB_COMPILER?: string;
    COMPACT_LAB_COMPILER_KIND?: string;
    COMPACT_LAB_WSL_DISTRO?: string;
  };
  hint?: string;
  /** Present only when requested with self_test=true. */
  selfTest?: SelfTestResult;
}

function formatWsl(wsl: WslInfo): string {
  if (!wsl.checked) return "not applicable";
  if (!wsl.available) return wsl.error ? `not available (${wsl.error})` : "no distros installed";
  return wsl.distros.length > 0 ? `available (${wsl.distros.join(", ")})` : "available";
}

export function formatCompilerInfoText(info: CompilerInfoResult): string {
  const lines: string[] = [];
  lines.push(`Platform: ${info.platform} ${info.arch}, Node ${info.nodeVersion}`);
  if (info.compiler.available) {
    const bits = [info.compiler.detected, `kind: ${info.compiler.kind}`];
    if (info.compiler.wslDistro) bits.push(`distro: ${info.compiler.wslDistro}`);
    lines.push(`Compiler: FOUND (${bits.join(", ")})`);
    lines.push(`Command: ${info.compiler.command}`);
    if (info.compiler.version) lines.push(`Version: ${info.compiler.version}`);
    if (info.compiler.versionError) lines.push(`Version check failed: ${info.compiler.versionError}`);
  } else {
    lines.push("Compiler: NOT FOUND");
  }
  if (info.platform === "win32") {
    lines.push(
      `Windows notes: built-in compact.exe on PATH: ${info.windows.compactExeCollision ? "yes (ignored)" : "not detected"}; WSL: ${formatWsl(info.windows.wsl)}`,
    );
  }
  if (info.checked.length > 0) {
    lines.push("Checked:");
    for (const entry of info.checked) lines.push(`  - ${entry}`);
  }
  if (info.hint) lines.push(`Hint: ${info.hint}`);
  if (info.selfTest) lines.push("", info.selfTest.report);
  return lines.join("\n");
}

export async function getCompilerInfo(
  input: CompilerInfoInput = {},
): Promise<{ result: CompilerInfoResult; text: string }> {
  const resolution = await resolveCompiler();
  const environment: CompilerInfoResult["environment"] = {};
  if (process.env.COMPACT_LAB_COMPILER) environment.COMPACT_LAB_COMPILER = process.env.COMPACT_LAB_COMPILER;
  if (process.env.COMPACT_LAB_COMPILER_KIND) {
    environment.COMPACT_LAB_COMPILER_KIND = process.env.COMPACT_LAB_COMPILER_KIND;
  }
  if (process.env.COMPACT_LAB_WSL_DISTRO) environment.COMPACT_LAB_WSL_DISTRO = process.env.COMPACT_LAB_WSL_DISTRO;

  let compiler: CompilerInfoResult["compiler"];
  if (resolution.compiler) {
    const versionInfo = await getCompilerVersion(resolution.compiler);
    compiler = {
      available: true,
      kind: resolution.compiler.kind,
      detected: describeCompiler(resolution.compiler) ?? resolution.compiler.label,
      command: resolution.compiler.command,
      label: resolution.compiler.label,
      viaEnv: resolution.compiler.viaEnv,
      ...(resolution.compiler.wslDistro ? { wslDistro: resolution.compiler.wslDistro } : {}),
      ...(versionInfo.version ? { version: versionInfo.version } : {}),
      ...(versionInfo.error ? { versionError: versionInfo.error } : {}),
    };
  } else {
    compiler = { available: false };
  }

  const result: CompilerInfoResult = {
    ok: resolution.compiler !== null,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    compiler,
    checked: resolution.checked,
    windows: resolution.windows,
    environment,
    ...(resolution.hint ? { hint: resolution.hint } : {}),
  };

  if (input.self_test === true) {
    result.selfTest = await runSelfTest();
  }

  return { result, text: formatCompilerInfoText(result) };
}

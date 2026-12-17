import { spawn } from "node:child_process";
import path from "node:path";

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  durationMs: number;
  error?: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

interface SpawnPlan {
  file: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

function quoteForCmd(value: string): string {
  // cmd.exe has its own quoting rules; wrapping in double quotes and escaping
  // embedded quotes is enough for the paths and compiler flags we pass.
  return `"${value.replace(/"/g, '\\"')}"`;
}

/**
 * Node cannot spawn `.cmd`/`.bat` files directly and cannot execute `.mjs`
 * scripts by path on Windows. Normalise both here so the rest of the code can
 * just talk about "the compiler command".
 */
export function planSpawn(command: string, args: string[]): SpawnPlan {
  const ext = path.extname(command).toLowerCase();

  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    return { file: process.execPath, args: [command, ...args] };
  }

  if (process.platform === "win32" && (ext === ".cmd" || ext === ".bat")) {
    const line = `"${[command, ...args].map(quoteForCmd).join(" ")}"`;
    return {
      file: process.env.ComSpec ?? "cmd.exe",
      args: ["/d", "/s", "/c", line],
      windowsVerbatimArguments: true,
    };
  }

  return { file: command, args };
}

/**
 * Run a child process, capture stdout/stderr, enforce a timeout and never
 * reject for a non-zero exit code.
 */
export function runCommand(
  command: string,
  args: string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxOutputBytes = options.maxOutputBytes ?? 4 * 1024 * 1024;
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const plan = planSpawn(command, args);
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let child: ReturnType<typeof spawn>;

    const append = (chunk: Buffer, which: "stdout" | "stderr") => {
      if (which === "stdout") {
        if (stdoutBytes >= maxOutputBytes) {
          stdoutTruncated = true;
          return;
        }
        const room = maxOutputBytes - stdoutBytes;
        const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
        stdoutBytes += slice.length;
        stdout += slice.toString("utf8");
        if (chunk.length > room) stdoutTruncated = true;
      } else {
        if (stderrBytes >= maxOutputBytes) {
          stderrTruncated = true;
          return;
        }
        const room = maxOutputBytes - stderrBytes;
        const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
        stderrBytes += slice.length;
        stderr += slice.toString("utf8");
        if (chunk.length > room) stderrTruncated = true;
      }
    };

    const finish = (
      exitCode: number | null,
      signal: NodeJS.Signals | null,
      error?: string,
    ) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        stdout,
        stderr,
        exitCode,
        signal,
        timedOut,
        durationMs: Date.now() - startedAt,
        ...(error !== undefined ? { error } : {}),
        stdoutTruncated,
        stderrTruncated,
      });
    };

    try {
      child = spawn(plan.file, plan.args, {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        windowsHide: true,
        windowsVerbatimArguments: plan.windowsVerbatimArguments ?? false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      finish(null, null, error instanceof Error ? error.message : String(error));
      return;
    }

    child.stdout?.on("data", (chunk: Buffer) => append(chunk, "stdout"));
    child.stderr?.on("data", (chunk: Buffer) => append(chunk, "stderr"));

    child.on("error", (error) => finish(null, null, error.message));
    child.on("close", (code, signal) => finish(code, signal));

    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // The process may have exited between the timer firing and kill().
      }
      // Give the close event a moment, but do not hang forever on Windows
      // where killing a wrapper process may not close its pipes.
      setTimeout(() => finish(null, null, `Timed out after ${timeoutMs} ms`), 2_000).unref();
    }, timeoutMs);
  });
}

/**
 * Normalise process output for parsing: strip BOMs/NULs (WSL and some Windows
 * tools emit UTF-16-ish output), CRLF and ANSI escapes.
 */
export function cleanOutput(value: string): string {
  return stripAnsi(value.replace(/^\uFEFF/, "").replace(/\0/g, "")).replace(/\r\n?/g, "\n");
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(value: string): string {
  return value.replace(ANSI_RE, "");
}

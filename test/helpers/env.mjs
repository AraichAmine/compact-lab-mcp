import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const fakeCompilerPath = fileURLToPath(new URL("./fake-compact.mjs", import.meta.url));

export function makeTempDir(prefix = "compact-lab-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

const MANAGED_ENV = [
  "COMPACT_LAB_COMPILER",
  "COMPACT_LAB_COMPILER_KIND",
  "COMPACT_LAB_WSL_DISTRO",
  "FAKE_COMPACT_MODE",
  "FAKE_COMPACT_LOG",
  "MIDNIGHT_NODE_URL",
  "MIDNIGHT_INDEXER_URL",
  "MIDNIGHT_PROOF_SERVER_URL",
];

export async function withEnv(vars, fn) {
  const saved = new Map();
  for (const key of MANAGED_ENV) saved.set(key, process.env[key]);
  try {
    for (const key of MANAGED_ENV) {
      if (Object.prototype.hasOwnProperty.call(vars, key)) {
        if (vars[key] === undefined) delete process.env[key];
        else process.env[key] = vars[key];
      } else {
        delete process.env[key];
      }
    }
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export function writeProjectSource(root, rel = "contract/hello.compact", content = "pragma language_version 0.29;\nexport circuit ping(): [] {}\n") {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
  return file;
}

export function readLog(logFile) {
  if (!fs.existsSync(logFile)) return [];
  return fs
    .readFileSync(logFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function compileInvocations(logFile) {
  return readLog(logFile).filter((entry) => !entry.args.includes("--version") && !entry.args.includes("--help"));
}

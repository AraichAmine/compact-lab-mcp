import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fallbackDiagnostic,
  parseCompilerOutput,
} from "../dist/lib/diagnostics.js";
import { formatDiagnostics } from "../dist/lib/format.js";

test("parses Compact Exception diagnostics with line/char and indented explanation", () => {
  const stderr = [
    "Compiling 2 circuits:",
    '  circuit "placeBid" (k=14, rows=10227)',
    '  circuit "revealBid" (k=14, rows=10200)',
    "Exception: private-bid.compact line 48 char 15:",
    "  potential witness-value disclosure must be declared but is not:",
    "    witness value potentially disclosed:",
    "      the value of parameter amount of exported circuit revealBid at line 38 char 26",
    "    nature of the disclosure:",
    "      ledger operation might disclose the witness value",
    "",
    "Overall progress [====================] 2/2",
  ].join("\n");

  const parsed = parseCompilerOutput("", stderr);
  assert.equal(parsed.announcedCircuitCount, 2);
  assert.deepEqual(parsed.circuits, [
    { name: "placeBid", k: 14, rows: 10227 },
    { name: "revealBid", k: 14, rows: 10200 },
  ]);
  assert.equal(parsed.diagnostics.length, 1);
  const diag = parsed.diagnostics[0];
  assert.equal(diag.severity, "error");
  assert.equal(diag.file, "private-bid.compact");
  assert.equal(diag.line, 48);
  assert.equal(diag.column, 15);
  assert.equal(diag.message, "potential witness-value disclosure must be declared but is not:");
  assert.deepEqual(
    diag.detail.split("\n"),
    [
      "witness value potentially disclosed:",
      "  the value of parameter amount of exported circuit revealBid at line 38 char 26",
      "nature of the disclosure:",
      "  ledger operation might disclose the witness value",
    ],
  );
  assert.equal(diag.source, "stderr");
  // Structured lines after the diagnostic must not be swallowed into detail.
  assert.deepEqual(parsed.otherLines, ["Overall progress [====================] 2/2"]);

  const formatted = formatDiagnostics(parsed.diagnostics);
  assert.equal(formatted[0], "  error: private-bid.compact:48:15: potential witness-value disclosure must be declared but is not:");
  assert.equal(formatted[1], "    witness value potentially disclosed:");
  assert.equal(formatted[2], "      the value of parameter amount of exported circuit revealBid at line 38 char 26");
  // The message is promoted to the header, never repeated in the detail block.
  assert.equal(
    formatted.filter((line) => line.includes("potential witness-value disclosure must be declared")).length,
    1,
  );
});

test("parses file:line:column diagnostics and warning ranges", () => {
  const stderr = [
    "src/main.compact:3:5: error: unexpected token",
    "  expected ';'",
    "src/main.compact:9:2-9:9: warning: unused declaration",
    "C:\\Users\\dev\\proj\\contract\\counter.compact:12:4: error: type mismatch",
  ].join("\n");

  const parsed = parseCompilerOutput("", stderr);
  assert.equal(parsed.diagnostics.length, 3);

  const [first, second, third] = parsed.diagnostics;
  assert.equal(first.severity, "error");
  assert.equal(first.file, "src/main.compact");
  assert.equal(first.line, 3);
  assert.equal(first.column, 5);
  assert.equal(first.message, "unexpected token");
  assert.match(first.detail, /expected ';'/);

  assert.equal(second.severity, "warning");
  assert.equal(second.line, 9);
  assert.equal(second.column, 2);
  assert.equal(second.endColumn, 9);
  assert.equal(second.message, "unused declaration");

  assert.equal(third.file, "C:\\Users\\dev\\proj\\contract\\counter.compact");
  assert.equal(third.line, 12);
  assert.equal(third.column, 4);
  assert.equal(third.message, "type mismatch");
});

test("parses generic CLI Error with cause and warning prefixes", () => {
  const stderr = [
    "Error: Failed to run compactc",
    "Caused by:",
    "0: Couldn't find compiler for aarch64-darwin (0.27.0)",
    "Warning: output directory already exists",
  ].join("\n");
  const parsed = parseCompilerOutput("", stderr);
  assert.equal(parsed.diagnostics.length, 2);
  assert.equal(parsed.diagnostics[0].severity, "error");
  assert.equal(parsed.diagnostics[0].message, "Failed to run compactc");
  assert.match(parsed.diagnostics[0].detail, /Couldn't find compiler/);
  assert.equal(parsed.diagnostics[1].severity, "warning");
  assert.equal(parsed.diagnostics[1].message, "output directory already exists");
});

test("deduplicates diagnostics across stdout/stderr and normalises CRLF/BOM/ANSI/NUL", () => {
  const message = "\uFEFFCompiling 1 circuits:\r\nmain.compact:4:1: error: boom\r\n";
  const color = "\u001b[31mmain.compact:4:1: error: boom\u001b[0m\n";
  const parsed = parseCompilerOutput(message, color + "\0");
  assert.equal(parsed.diagnostics.length, 1);
  assert.equal(parsed.diagnostics[0].file, "main.compact");
  assert.equal(parsed.diagnostics[0].message, "boom");
  // Circuit output came from stdout and must survive.
  assert.equal(parsed.announcedCircuitCount, 1);
});

test("merges circuit lines split across streams without duplicates", () => {
  const stdout = 'Compiling 1 circuits:\n  circuit "a" (k=9, rows=100)\n';
  const stderr = '  circuit "b" (k=10, rows=250)\n';
  const parsed = parseCompilerOutput(stdout, stderr);
  assert.deepEqual(parsed.circuits, [
    { name: "a", k: 9, rows: 100 },
    { name: "b", k: 10, rows: 250 },
  ]);
});

test("fallbackDiagnostic extracts the first useful line", () => {
  const diag = fallbackDiagnostic("\n  something broke badly\nmore detail");
  assert.equal(diag.severity, "error");
  assert.equal(diag.message, "Compilation failed: something broke badly");
  assert.match(diag.detail, /more detail/);
});

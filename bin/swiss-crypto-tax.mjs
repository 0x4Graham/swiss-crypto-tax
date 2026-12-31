#!/usr/bin/env node
// Entry point: `swiss-crypto-tax init`, `swiss-crypto-tax report` (default), `swiss-crypto-tax demo`.
const COMMANDS = new Set(["init", "report", "demo"]);
const first = process.argv[2];
const command = COMMANDS.has(first) ? first : "report";
if (COMMANDS.has(first)) process.argv.splice(2, 1);
if (command === "demo") process.argv.push("--demo");

try {
  if (command === "init") {
    const { runInit } = await import("../src/init.mjs");
    await runInit();
  } else {
    await import("../src/cli.mjs");
  }
} catch (e) {
  console.error(`\nError: ${e.message}`);
  if (process.env.SWISS_CRYPTO_TAX_DEBUG) console.error(e.stack);
  process.exit(1);
}

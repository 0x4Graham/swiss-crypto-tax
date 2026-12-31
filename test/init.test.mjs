import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { addressKind, buildConfig, parseYears, runInit } from "../src/init.mjs";

const BIN = fileURLToPath(new URL("../bin/swiss-crypto-tax.mjs", import.meta.url));
const now = new Date(Date.UTC(2026, 5, 1));
const EVM = "0x1111111111111111111111111111111111111111";
const SOL = "So11111111111111111111111111111111111111112";

test("addresses: EVM and Solana are accepted, anything else is not", () => {
  assert.equal(addressKind(EVM), "evm");
  assert.equal(addressKind(SOL), "solana");
  assert.equal(addressKind("cosmos1abcdefghijklmnopqrstuvwxyz0123456789abc"), null);
  assert.equal(addressKind("0x1234"), null);
  assert.equal(addressKind("vitalik.eth"), null);
});

test("tax years default to the last completed year and reject nonsense", () => {
  assert.deepEqual(parseYears("", now), [2025]);
  assert.deepEqual(parseYears("2025, 2023 2024,2025", now), [2023, 2024, 2025]);
  assert.throws(() => parseYears("2027", now));
  assert.throws(() => parseYears("last year", now));
});

test("config only lists the exchanges that were chosen", () => {
  const c = buildConfig({ years: [2024, 2025], wallets: [{ label: "A", address: EVM }], gate: true, notCovered: ["Binance"] });
  assert.deepEqual(c.exchanges, { gate: { since: "2020-01-01" } });
  assert.deepEqual(Object.keys(c.overrides.pricesByYear), ["2024", "2025"]);
  assert.equal(c.notCovered[0].label, "Binance");
});

test("setup writes a config and a private .env, and re-asks on bad input", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "swiss-crypto-tax-init-"));
  const answers = [
    "2031", // rejected
    "2024,2025",
    "Zurich", // rejected
    "zh",
    "not-an-address", // rejected
    EVM,
    "Main",
    EVM, // duplicate, rejected
    SOL,
    "", // default label
    "", // done with wallets
    "/no/such/file.csv", // rejected
    "", // no Coinbase
    "y", // Kraken through its API, so no file is asked for
    "y", // Gate
    "Binance, Bitcoin cold wallet",
    "zk_test_key",
  ];
  const lines = [];
  const r = await runInit({ cwd, now, ask: async () => answers.shift(), log: (m) => lines.push(m) });
  assert.equal(answers.length, 0);
  assert.equal(r.written, true);
  const cfg = JSON.parse(readFileSync(path.join(cwd, "swiss-crypto-tax.config.json"), "utf8"));
  assert.deepEqual(cfg.taxYears, [2024, 2025]);
  assert.equal(cfg.canton, "ZH");
  assert.deepEqual(cfg.wallets, [{ label: "Main", address: EVM }, { label: "So1111…1112", address: SOL }]);
  assert.deepEqual(cfg.notCovered.map((n) => n.label), ["Binance", "Bitcoin cold wallet"]);
  const env = readFileSync(path.join(cwd, ".env"), "utf8");
  assert.match(env, /^ZERION_API_KEY=zk_test_key$/m);
  assert.match(env, /^GATE_API_KEY=$/m);
  assert.match(env, /^KRAKEN_API_SECRET=$/m);
  assert.deepEqual(cfg.exchanges, { kraken: { api: true, since: "2013-01-01" }, gate: { since: "2020-01-01" } });
  assert.equal(statSync(path.join(cwd, ".env")).mode & 0o777, 0o600);
  assert.match(readFileSync(path.join(cwd, ".gitignore"), "utf8"), /swiss-crypto-tax\.config\.json/);
  assert.ok(lines.some((l) => /not tax advice/.test(l)));

  // a second run does not overwrite without a yes, and keeps the key
  const again = await runInit({ cwd, now, ask: async () => "n", log: () => {} });
  assert.equal(again.written, false);
  assert.match(readFileSync(path.join(cwd, ".env"), "utf8"), /zk_test_key/);
});

test("the swiss-crypto-tax command: demo builds a report, a missing config gives a helpful error", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "swiss-crypto-tax-cli-"));
  const out = execFileSync(process.execPath, [BIN, "demo"], { cwd, encoding: "utf8" });
  assert.match(out, /Taxable wealth/);
  assert.match(out, /not tax advice/);
  assert.match(readFileSync(path.join(cwd, "out", "demo", "report.html"), "utf8"), /DEMO DATA/);
  assert.throws(
    () => execFileSync(process.execPath, [BIN, "report"], { cwd, encoding: "utf8", stdio: "pipe" }),
    (e) => e.status === 1 && /Run "swiss-crypto-tax init"/.test(e.stderr) && !/at file:/.test(e.stderr),
  );
  writeFileSync(path.join(cwd, "swiss-crypto-tax.config.json"), JSON.stringify(buildConfig({ years: [2025], wallets: [{ label: "A", address: EVM }] })));
  assert.throws(
    () => execFileSync(process.execPath, [BIN], { cwd, encoding: "utf8", stdio: "pipe", env: { ...process.env, ZERION_API_KEY: "" } }),
    (e) => /ZERION_API_KEY is not set/.test(e.stderr),
  );
});

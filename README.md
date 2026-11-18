# tasx

Swiss tax report for self-custody crypto wallets, built on the [Zerion API](https://developers.zerion.io/recipes).

It reads the full decoded history of every wallet you list and produces what a Swiss private investor needs for the return:

| Section | Swiss treatment | How it is computed |
| - | - | - |
| Wealth tax | Holdings are taxable wealth at their value on 31 December | Balances rebuilt from history, priced in CHF at year end |
| Income tax | Staking, lending and liquidity rewards and airdrops are income at CHF value on receipt | Claims, plus receipts from a transaction your own wallet sent (marked "probable") |
| Capital gains | Tax-free for private investors, losses not deductible (Art. 16 para. 3 DBG) | FIFO in CHF on swaps, shown for information |
| Trader status | ESTV Kreisschreiben Nr. 36 safe-harbour criteria | Holding period, turnover vs. opening value, gains vs. income, debt, derivatives |
| Review list | Depends on what the transfer was | Transfers to or from addresses that are not yours |

This is not tax advice. Confirm the treatment with your tax office or a Swiss tax advisor before filing.

## Run it

Needs Node 20.12 or newer and a Zerion API key from <https://dashboard.zerion.io>. No dependencies to install.

```bash
cp .env.example .env
```

```bash
cp tasx.config.example.json tasx.config.json
```

Put the key in `.env` and your wallets in `tasx.config.json` (both are git-ignored), then:

```bash
npm run report
```

Output lands in `out/<year>/`: `report.html` (print it to PDF for your files), plus `holdings.csv`, `income.csv`, `realized-gains.csv`, `review.csv`, `transactions.csv` and `summary.json`.

Other commands:

```bash
npm run report -- --year 2024
```

```bash
npm run demo
```

```bash
npm test
```

`npm run demo` builds a report from built-in sample data without a key or network access. API responses are cached in `.cache/`, so re-runs after editing the config cost no quota; pass `--refresh` to refetch.

## Configuration: `tasx.config.json`

- `taxYears`: calendar years to report, for example `[2023, 2024, 2025]`. History is fetched once and shared; with more than one year a side-by-side `out/overview.html` is written too.
- `canton`: shown on the report.
- `netIncomeCHF`: your net income for the year, used for the "gains below 50% of income" criterion. Optional.
- `reviewThresholdCHF`: smallest external transfer listed for review in the HTML report (the CSV has all of them).
- `wallets`: `{ label, address }` for each EVM or Solana address.
- `notCovered`: accounts Zerion cannot read (exchanges, other chains). Listed on the report as a reminder to declare them separately.
- `incomeRules`: standing income rules, `{ wallet, symbol, label }`. Every receipt of that token in that wallet counts as income, for example vested tokens.
- `validators`: Ethereum validators funded from your wallets, `{ label, depositWallet, withdrawalWallet, principalEth, activeFrom, activeTo, exitDate, rewardsEth }`. Exits and rewards are credited without a transaction, so take these from a beacon chain explorer. Staked ETH counts as wealth until `exitDate`; rewards are spread evenly over the active period.
- `overrides.pricesByYear`: CHF year-end price by symbol or Zerion fungible ID, per year. Use this for the official ESTV Kursliste rates, which take precedence over market prices: `{ "2025": { "ETH": 2345.67 } }`.
- `overrides.transactions`: reclassify a transaction by hash: `income`, `not_income`, `internal`, `gift` or `ignore`.

## Exchange accounts

Exchanges are added under `exchanges` in the config and treated like wallets, so a withdrawal to one of your wallets (or a deposit from one) is matched and neutral, and coins keep the cost basis they were bought at.

| Exchange | Source | Config | Gives |
| - | - | - | - |
| Coinbase | "Statement – All accounts" CSV, generated in CHF | `"coinbase": { "file": "/path/to/statement.csv" }` | Balances, trades, rewards as income |
| Kraken | Spot trades CSV | `"kraken": { "tradesFile": "/path/to/trades.csv" }` | Turnover, cost basis and gains only. The export has no deposits or withdrawals, so no balances |
| Gate | API v4 | `"gate": { "since": "2020-01-01" }` plus `GATE_API_KEY` and `GATE_API_SECRET` in `.env` | Deposits, withdrawals, spot trades, payouts from the account book, today's balances |

For Gate, create an API v4 key with read-only permission on spot and wallet, and no trade or withdrawal rights. History is fetched in 30-day windows and cached under `.cache/gate`, so the first run makes a few hundred requests and later runs only refetch the current window. Set `GATE_API_HOST` if your account is on a regional host. The record types seen in the account book are written to `out/gate-account-book-types.json`.

Amounts quoted in USD, USDT or USDC are converted to CHF with the nearest stablecoin price seen in your own on-chain history. A statement that starts after the account was opened leaves the opening balance out, which shows up as negative balances for that exchange.

## Rules the engine applies

- The tax year runs 1 January to 31 December in Europe/Zurich time.
- All values are in CHF as Zerion reports them at transaction time.
- Transfers between listed wallets are neutral. A lone outgoing transfer followed within 6 hours by a matching incoming one on another chain or wallet is treated as a bridge.
- Only swaps (`trade`) realise a gain. DeFi deposits and withdrawals, sends and fees consume cost-basis lots without a gain.
- Cost basis of anything received is its CHF value on receipt.
- Receipts and sends whose app is a known exchange or bridge are neutral and kept out of the review list.
- A Zerion price more than 25× off the median of that token's other prices in your history is replaced by the nearest-in-time sane price and listed under "Data quality".
- ETH sent to the beacon chain deposit contract is a validator stake and stays on the books. A deposit that returns no receipt token is carried at the underlying asset's price until a matching withdrawal.
- A receipt from a transaction your own wallet sent counts as probable income unless it comes from a lending app or pays out ETH or a stablecoin; those go to the review list.
- Failed transactions move nothing but their gas is deducted.
- Transactions Zerion flags as spam are excluded.

## Known limits

- Rewards that accrue without a transaction (rebasing tokens such as stETH and aTokens, value-accruing tokens such as wstETH or vault shares) are not detected as income.
- Open loans and loan interest are not rebuilt historically. Loans reduce taxable wealth and interest is deductible, so add them by hand.
- NFTs are not valued.
- Year-end prices come from Zerion's charts: daily points within the last year, 4-day spacing beyond that.
- Airdrops pushed to you by someone else's transaction look like a plain receipt and land in the review list, not in income.
- Zerion's wallet value chart does not cover every chain (Monad, for example), so the opening value used for the turnover test can be too low.

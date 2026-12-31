# swiss-crypto-tax

Swiss tax figures for your crypto, worked out on your own computer.

You give it your wallet addresses and, if you use them, exchange records. It rebuilds your history and writes a report with what a private investor in Switzerland has to declare: the value of your holdings on 31 December, the income you received during the year, and the trading figures a tax office looks at.

> **This is not tax advice, and it can be wrong.** swiss-crypto-tax organises your data according to published Swiss federal practice. It has been checked against a small number of real portfolios, not a wide range of them. Read the [limits](#limits) before you rely on a number, and confirm the treatment with your tax office or a Swiss tax advisor before you file. Use is at your own risk; see the full [disclaimer](#disclaimer).

## What you get

For each tax year, in CHF:

| Section | Swiss treatment | How swiss-crypto-tax works it out |
| - | - | - |
| Wealth | Holdings are taxable wealth at their value on 31 December (Wertschriftenverzeichnis) | Balances rebuilt from your full history, priced at year end |
| Debts | Open loans are deductible from wealth (Schuldenverzeichnis) | Loans drawn on lending protocols, less repayments |
| Income | Staking, lending and liquidity rewards, airdrops and token pay are income at their value on receipt | Reward claims, exchange rewards, validator rewards, and rules you set |
| Capital gains | Tax-free for private investors, losses not deductible (Art. 16 para. 3 DBG) | FIFO in CHF on swaps and exchange trades, for information |
| Trader status | Five safe-harbour criteria of ESTV Kreisschreiben Nr. 36 | Holding period, turnover, gains against income, debt, derivatives |
| To classify | Depends on what each transfer was | Transfers to or from addresses that are not yours, with explorer links |

Output goes to `out/<year>/`: a printable `report.html`, and `holdings.csv`, `income.csv`, `realized-gains.csv`, `review.csv`, `transactions.csv` and `summary.json`. With more than one year you also get `out/overview.html`, which sets the years side by side.

To see a report before setting anything up:

```bash
npx github:0x4Graham/swiss-crypto-tax demo
```

That uses built-in sample data and needs no key and no network.

## Your data stays with you

swiss-crypto-tax runs locally. Your config, API keys and reports are files in the folder you run it from, and nothing is sent to the authors of swiss-crypto-tax.

It does talk to the services it reads from:

- **Zerion** receives your wallet addresses, because that is how it returns their history. You use your own Zerion API key.
- **Kraken** and **Gate** receive signed read-only requests, if you turn those integrations on.

Coinbase is read from a file you export yourself, and so is Kraken if you use its trades export instead of the API.

## Quick start

You need [Node.js](https://nodejs.org) 20.12 or newer and a Zerion API key from <https://dashboard.zerion.io>.

Make a folder for your tax files and run the setup in it:

```bash
npx github:0x4Graham/swiss-crypto-tax init
```

It asks for the tax years, your canton, your wallet addresses, any exchange files and your Zerion key, then writes `swiss-crypto-tax.config.json` and `.env` in that folder. Then:

```bash
npx github:0x4Graham/swiss-crypto-tax report
```

The first run fetches your whole history, which takes a few minutes for a few thousand transactions. Responses are cached in `.cache/`, so later runs are fast and cost almost no API quota. Pass `--refresh` to fetch again.

Year-end prices are written to `swiss-crypto-tax.prices.json` the first time they are fetched and reused after that, so a closed year's figures do not shift between runs. Keep that file with your tax records.

Open `out/<year>/report.html` in a browser. To keep a copy, print it to PDF.

## After the first run

The first report is a draft. To make it right:

1. **Check the wallet list is complete.** A missing wallet shows up as transfers to an unknown address.
2. **Classify the transfers** in section 5 of the report. Receipts that were pay, rewards or airdrops are income; exchange withdrawals and purchases are not. Set them by transaction hash under `overrides.transactions`.
3. **Enter the official ESTV year-end rates** for your larger holdings under `overrides.pricesByYear`. Where the ESTV publishes a rate (Kursliste), it takes precedence over a market price.
4. **Add what swiss-crypto-tax cannot see**: validator exits and rewards, accounts on exchanges or chains it does not read.
5. **Run it again.**

## Configuration

Everything lives in `swiss-crypto-tax.config.json`. `swiss-crypto-tax init` writes it; edit it by hand to refine.

| Key | Meaning |
| - | - |
| `taxYears` | Calendar years to report, for example `[2024, 2025]` |
| `canton` | Shown on the report. swiss-crypto-tax does not calculate cantonal tax |
| `taxStatus` | Set to `"private"` once you are filing as a private investor |
| `netIncomeCHF` | Your net income, for the "gains below 50% of income" criterion. Optional |
| `reviewThresholdCHF` | Smallest external transfer listed for review in the report. The CSV has all of them |
| `wallets` | `{ label, address }` for each EVM or Solana address |
| `exchanges` | See [Exchange accounts](#exchange-accounts) |
| `notCovered` | `{ label, reason }` for accounts swiss-crypto-tax cannot read, printed on the report as a reminder |
| `incomeRules` | `{ wallet, symbol, label, onSalaryCertificate }`: every receipt of that token in that wallet is income, for example vested tokens |
| `validators` | Ethereum validators you funded. See below |
| `overrides.pricesByYear` | CHF year-end price by symbol, per year: `{ "2025": { "ETH": 2364.08 } }` |
| `overrides.transactions` | Reclassify by transaction hash: `income`, `not_income`, `internal`, `gift` or `ignore` |

### Ethereum validators

Validator exits and rewards are credited without a transaction, so swiss-crypto-tax cannot see them. It does detect deposits to the beacon chain deposit contract and tells you. Look the validator up on a beacon chain explorer and add:

```json
{
  "label": "Validator 123456",
  "depositWallet": "0x…",
  "withdrawalWallet": "0x…",
  "principalEth": 32,
  "activeFrom": "2024-03-11",
  "activeTo": "2025-06-11",
  "exitDate": "2025-06-12",
  "rewardsEth": 1.10
}
```

Staked ETH counts as wealth until `exitDate`. Rewards are spread evenly over the active period and valued at that period's median ETH price, so treat that income figure as an estimate.

## Exchange accounts

Exchanges are treated like wallets. A withdrawal to one of your wallets, or a deposit from one, is matched and cancels out, and coins keep the cost basis they were bought at.

| Exchange | Source | Config | Gives |
| - | - | - | - |
| Coinbase | "Statement – All accounts" CSV, generated in CHF | `"coinbase": { "file": "/path/to/statement.csv" }` | Balances, trades, rewards as income |
| Kraken | API | `"kraken": { "api": true, "since": "2013-01-01" }`, plus `KRAKEN_API_KEY` and `KRAKEN_API_SECRET` in `.env` | Trades, deposits, withdrawals, staking and Earn rewards as income, and balances, from the account ledger |
| Kraken | Spot trades CSV, if you would rather not create a key | `"kraken": { "tradesFile": "/path/to/trades.csv" }` | Turnover, cost basis and gains. No balances: the export has no deposits or withdrawals |
| Gate | API v4 | `"gate": { "since": "2020-01-01" }`, plus `GATE_API_KEY` and `GATE_API_SECRET` in `.env` | Spot trades, transfers, payouts and balances from the account book |

For Kraken, create an API key with only the permissions "Query Funds" and "Query Ledger Entries": no trading, deposit or withdrawal rights. Kraken limits how fast the ledger can be read, so the first run takes a few seconds per 50 entries; closed years are cached after that. If both `api` and `tradesFile` are set, the API is used. Margin and futures costs move the balance but are not treated as income or gains.

For Gate, create an API v4 key with read-only permission on spot and wallet, and no trade or withdrawal rights. Set `GATE_API_HOST` in `.env` if your account is on a regional host.

Export a statement from the day the account was opened. One that starts later leaves the opening balance out, which shows up as negative balances for that exchange.

Other exchanges are not supported yet. List them under `notCovered` and declare them from the provider's own year-end statement.

## Rules the engine applies

- The tax year runs 1 January to 31 December in Europe/Zurich time. All values are in CHF at transaction time.
- Transfers between your own wallets and exchange accounts are neutral. A lone outgoing transfer followed within 6 hours by a matching incoming one elsewhere is treated as a bridge.
- Only swaps and exchange trades realise a gain. Deposits, withdrawals, sends and fees use up cost-basis lots without a gain.
- The cost basis of anything received is its CHF value on receipt.
- A receipt from a transaction your own wallet sent is "probable" income, unless it comes from a lending app or pays out ETH or a stablecoin; those go to the review list.
- Transactions carrying Aave-style debt tokens are loans drawn or repaid. They are not income, and the open balance is reported as debt.
- Aave and Spark receipt tokens are valued at the price of the asset supplied.
- ETH sent to the beacon chain deposit contract is a validator stake and stays on the books.
- A Zerion price more than 25× off the median of that token's other prices in your history is replaced by the nearest sane price and listed in the report.
- Amounts quoted in USD or a stablecoin on an exchange are converted to CHF with the nearest stablecoin price in your own history.
- Failed transactions move nothing, but their gas is deducted. Transactions Zerion flags as spam are left out.

## Limits

- **It does not calculate tax.** It produces the figures to declare.
- **It covers EVM chains and Solana only**, as far as Zerion indexes them. Bitcoin, Cosmos chains and others are not read.
- **Income it cannot see:** rewards that accrue inside a token without a transaction (stETH, wstETH, aTokens, vault shares), validator rewards unless you enter them, and airdrops pushed to you by someone else's transaction, which land in the review list.
- **Loans:** only Aave-style debt tokens are recognised. Accrued interest is not included, and interest paid is not calculated.
- **Not handled:** NFTs are not valued. Perpetuals, options and prediction markets are flagged, not accounted for. Liquidity-pool positions are valued only where the pool token has a price.
- **Prices** come from Zerion's charts: daily points within the last year, one point every 4 days before that. Run the report for a year before the following year ends to pin daily prices. Tokens without a price use their last transaction price and are marked as estimates.
- **The "probable income" heuristic is a guess.** Check every row.
- **Cantonal practice differs** in places, and the treatment of token pay, staking and DeFi is still developing.

Found a case it gets wrong? Open an issue with the transaction type and chain. Leave out addresses, hashes and amounts you would not want public.

## Development

There are no dependencies.

```bash
npm test
```

```bash
npm run demo
```

`src/engine.mjs` holds the tax rules, `src/exchanges/` the exchange importers, and `src/report.mjs` and `src/overview.mjs` the output.

## Disclaimer

**No tax, legal or financial advice.** This software is an informational tool. Nothing it produces, and nothing in this repository, is tax, legal, accounting or financial advice, and using it does not create an advisory or other professional relationship with the authors or contributors. They are not acting as your tax advisor, fiduciary or representative.

**No warranty.** The software and all of its output are provided "as is" and "as available", without warranty of any kind, express or implied, including but not limited to warranties of accuracy, completeness, merchantability, fitness for a particular purpose and non-infringement. Reports may contain errors, omissions, misclassified transactions and incorrect valuations. The software depends on third-party data (including blockchain indexers, price feeds and exchange exports) that may be incomplete, delayed or wrong, and on an interpretation of Swiss federal and cantonal tax practice that may be mistaken, may not apply to your circumstances, and may be out of date.

**Your responsibility.** You alone are responsible for the completeness and correctness of any tax return or other filing you submit, and for verifying every figure before relying on it. The tax authorities' own assessment, including the rates published by the Swiss Federal Tax Administration, prevails over anything this software produces. Have your figures and their treatment confirmed by a qualified Swiss tax advisor or your cantonal tax office before filing.

**Limitation of liability.** To the maximum extent permitted by applicable law, the authors and contributors shall not be liable for any claim, damages or other liability, whether direct, indirect, incidental, special, consequential or punitive, arising out of or in connection with the software or its use. This includes, without limitation, additional tax assessments, back taxes, interest, penalties, fines, professional fees, lost profits and loss of data, whether in an action of contract, tort or otherwise, and even if advised of the possibility of such damages. Nothing in this section excludes liability that cannot be excluded under mandatory law.

**No affiliation.** This project is not affiliated with, endorsed by or approved by the Swiss Federal Tax Administration, any cantonal tax authority, Zerion, or any exchange or protocol it reads data from. All trademarks belong to their respective owners.

By using the software you accept these terms. If you do not accept them, do not use it. The [MIT licence](LICENSE) applies in addition to, and is not limited by, this section.

## Licence

MIT. See [LICENSE](LICENSE).

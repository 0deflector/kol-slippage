# kol-slippage
# KOL-SLIPPAGE

Status: Early WIP (Work in Progress) — Currently fetches and dumps raw Solana transaction history via Helius for a given wallet. Swap parsing and copy-trader slippage math are not implemented yet.

An open-source CLI tool (GNU GPLv3) for auditing Solana copy-trader slippage from GitHub Codespaces or a local terminal.

## Setup (GitHub Codespaces or Local)

1. Install dependencies: `npm install`
2. Create a local `.env` file (do not commit this file; it is ignored by Git) containing `HELIUS_API_KEY=your_helius_api_key_here`.

## Example Usage

Pass any Solana wallet address as an argument (no `<` or `>` brackets):

    npx tsx src/index.ts 2fg5QD1eD7rzNNCsvnhmXFm5hqNgwTTG8p7kQ6f3rx6f

### What you'll see right now
- `Checking transactions for: <wallet>...`
- Raw JSON transaction history from Helius (`slot`, `blockTime`, `meta.preBalances`, `meta.postBalances`, `meta.preTokenBalances`, `meta.postTokenBalances`).

## Roadmap / Known Limitations
- [ ] Filter and parse actual DEX swaps from raw transactions
- [ ] Calculate entry prices from `preTokenBalances` and `postTokenBalances`
- [ ] Estimate post-slot copy-trader slippage percentages
- [ ] Add clearer CLI formatting and error messages

## License

GNU GPLv3 — see `LICENSE`. 

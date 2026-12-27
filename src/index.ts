// KOL-SLIPPAGE - Copyright (C) 2026 @0Deflector
// Licensed under GNU GPLv3 - see LICENSE file.

import "dotenv/config";
import { createHelius } from "helius-sdk";

const apiKey = process.env.HELIUS_API_KEY;
if (!apiKey) {
  throw new Error("Missing HELIUS_API_KEY in .env file");
}

const targetWalletArg = process.argv[2];
if (!targetWalletArg) {
  throw new Error("Usage: npx tsx src/index.ts <SOLANA_WALLET_ADDRESS>");
}
const targetWallet: string = targetWalletArg;

const helius = createHelius({ apiKey });

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const LAMPORTS_PER_SOL = 1_000_000_000;

interface ParsedSwap {
  time: string;
  slot: number;
  side: "BUY" | "SELL";
  tokenMint: string;
  solAmount: string;
  tokenAmount: string;
  entryPriceSol: string;
  signature: string;
}

function getAccountKeys(tx: any): string[] {
  const keys = tx?.transaction?.message?.accountKeys ?? [];
  return keys.map((k: any) => (typeof k === "string" ? k : k.pubkey));
}

function parseSwap(tx: any, wallet: string): ParsedSwap | null {
  const meta = tx?.meta;
  if (!meta || meta.err) return null;

  const accountKeys = getAccountKeys(tx);
  const walletIndex = accountKeys.indexOf(wallet);
  if (walletIndex === -1) return null;

  // 1. Native SOL delta (excluding network fee paid by signer if wallet is fee payer)
  const preLamports = Number(meta.preBalances?.[walletIndex] ?? 0);
  const postLamports = Number(meta.postBalances?.[walletIndex] ?? 0);
  const fee = walletIndex === 0 ? Number(meta.fee ?? 0) : 0;
  let solDelta = (postLamports - preLamports + fee) / LAMPORTS_PER_SOL;

  // 2. Token deltas owned by the target wallet
  const tokenDeltas = new Map<string, number>();

  for (const b of meta.preTokenBalances ?? []) {
    if (b.owner !== wallet) continue;
    const amt = Number(b.uiTokenAmount?.uiAmount ?? 0);
    tokenDeltas.set(b.mint, (tokenDeltas.get(b.mint) ?? 0) - amt);
  }

  for (const b of meta.postTokenBalances ?? []) {
    if (b.owner !== wallet) continue;
    const amt = Number(b.uiTokenAmount?.uiAmount ?? 0);
    tokenDeltas.set(b.mint, (tokenDeltas.get(b.mint) ?? 0) + amt);
  }

  // Fold any Wrapped SOL (WSOL) change into the total SOL delta
  if (tokenDeltas.has(WSOL_MINT)) {
    solDelta += tokenDeltas.get(WSOL_MINT)!;
    tokenDeltas.delete(WSOL_MINT);
  }

  // Find the non-SOL token with the largest non-zero balance change
  let mainMint = "";
  let mainDelta = 0;
  for (const [mint, delta] of tokenDeltas.entries()) {
    if (Math.abs(delta) > Math.abs(mainDelta)) {
      mainMint = mint;
      mainDelta = delta;
    }
  }

  // Ignore non-swap transfers or dust
  if (!mainMint || Math.abs(mainDelta) === 0 || Math.abs(solDelta) < 0.0001) {
    return null;
  }

  const side: "BUY" | "SELL" = mainDelta > 0 ? "BUY" : "SELL";
  const absSol = Math.abs(solDelta);
  const absTokens = Math.abs(mainDelta);
  const price = absSol / absTokens;
  const sig = tx.transaction?.signatures?.[0] ?? "";

  return {
    time: tx.blockTime
      ? new Date(tx.blockTime * 1000).toISOString().replace("T", " ").slice(0, 19)
      : "unknown",
    slot: Number(tx.slot ?? 0),
    side,
    tokenMint: mainMint,
    solAmount: absSol.toFixed(4),
    tokenAmount: absTokens.toLocaleString("en-US", { maximumFractionDigits: 2 }),
    entryPriceSol: price.toExponential(4),
    signature: sig ? `${sig.slice(0, 8)}...` : "",
  };
}

async function main() {
  console.log(`Auditing recent swaps for: ${targetWallet}...`);

  const params = [
    targetWallet,
    {
      transactionDetails: "full",
      limit: 25,
      maxSupportedTransactionVersion: 1,
      filters: {
        tokenAccounts: "balanceChanged",
        status: "succeeded",
      },
    },
  ] as const;
  const response: any = await helius.getTransactionsForAddress([
    params[0],
    {
      ...params[1],
      transactionDetails: "full" as const,
    },
  ]);

  const txs: any[] = Array.isArray(response) ? response : response?.data ?? [];
  console.log(`Fetched ${txs.length} transactions from Helius.`);

  const swaps = txs
    .map((tx) => parseSwap(tx, targetWallet))
    .filter((s): s is ParsedSwap => s !== null);

  if (swaps.length === 0) {
    if (txs.length > 0) {
      const sample = txs[0];
      const keys = getAccountKeys(sample);
      console.log("Sample tx keys count:", keys.length);
      console.log("Wallet found in keys?:", keys.includes(targetWallet));
      console.log("Sample preTokenBalances:", sample?.meta?.preTokenBalances?.length ?? 0);
      console.log("Sample postTokenBalances:", sample?.meta?.postTokenBalances?.length ?? 0);
    }
    console.log("No SOL-to-token swaps found in the last 25 transactions.");
    return;
  }

  console.table(swaps);
}

main().catch(console.error);
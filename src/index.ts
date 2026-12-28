// KOL-SLIPPAGE - Copyright (C) 2026 @0Deflector
// Licensed under GNU GPLv3 - see LICENSE file.

import "dotenv/config";
import { createHelius } from "helius-sdk";

const apiKey = process.env.HELIUS_API_KEY;
if (!apiKey) {
  throw new Error("Missing HELIUS_API_KEY in .env file");
}

const args = process.argv.slice(2);
const targetWallet = args.find((a) => !a.startsWith("--"));
if (!targetWallet || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(targetWallet)) {
  throw new Error(
    "Usage: npx tsx src/index.ts <SOLANA_WALLET_ADDRESS> [--limit 25]"
  );
}

const limitIdx = args.indexOf("--limit");
const limit =
  limitIdx !== -1 && args[limitIdx + 1]
    ? Math.min(Math.max(Number(args[limitIdx + 1]) || 25, 1), 100)
    : 25;

const helius = createHelius({ apiKey });

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const LAMPORTS_PER_SOL = 1_000_000_000;
const SLOT_WINDOW = 5; // Look 1-5 slots after the KOL buy

interface ParsedSwap {
  time: string;
  slot: number;
  side: "BUY" | "SELL";
  tokenMint: string;
  symbol: string;
  solAmount: number;
  tokenAmount: number;
  priceSol: number;
  copySlippagePct: string;
  signature: string;
}

function getAccountKeys(tx: any): string[] {
  const keys = tx?.transaction?.message?.accountKeys ?? [];
  return keys.map((k: any) => (typeof k === "string" ? k : k.pubkey));
}

function parseSwap(tx: any, wallet: string): Omit<ParsedSwap, "symbol" | "copySlippagePct"> | null {
  const meta = tx?.meta;
  if (!meta || meta.err) return null;

  const accountKeys = getAccountKeys(tx);
  const walletIndex = accountKeys.indexOf(wallet);

  // 1. Native SOL delta (only if wallet is in accountKeys)
  let solDelta = 0;
  if (walletIndex !== -1) {
    const preLamports = Number(meta.preBalances?.[walletIndex] ?? 0);
    const postLamports = Number(meta.postBalances?.[walletIndex] ?? 0);
    const fee = walletIndex === 0 ? Number(meta.fee ?? 0) : 0;
    solDelta = (postLamports - preLamports + fee) / LAMPORTS_PER_SOL;
  }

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

  // Fallback: if the wallet had 0 matching owner entries (common on routed/bot swaps),
  // inspect the pool/other token deltas so we still detect the swap pair.
  if (tokenDeltas.size === 0) {
    for (const b of meta.preTokenBalances ?? []) {
      const amt = Number(b.uiTokenAmount?.uiAmount ?? 0);
      tokenDeltas.set(b.mint, (tokenDeltas.get(b.mint) ?? 0) - amt);
    }
    for (const b of meta.postTokenBalances ?? []) {
      const amt = Number(b.uiTokenAmount?.uiAmount ?? 0);
      tokenDeltas.set(b.mint, (tokenDeltas.get(b.mint) ?? 0) + amt);
    }
    // Flip signs since pool's gain is the trader's loss (and vice versa)
    for (const [mint, delta] of tokenDeltas.entries()) {
      tokenDeltas.set(mint, -delta);
    }
  }

  // Fold Wrapped SOL (WSOL) into solDelta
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

  if (!mainMint || Math.abs(mainDelta) === 0 || Math.abs(solDelta) < 0.0001) {
    return null;
  }

  const side: "BUY" | "SELL" = mainDelta > 0 ? "BUY" : "SELL";
  const absSol = Math.abs(solDelta);
  const absTokens = Math.abs(mainDelta);
  const sig = tx.transaction?.signatures?.[0] ?? "";

  return {
    time: tx.blockTime
      ? new Date(tx.blockTime * 1000).toISOString().replace("T", " ").slice(0, 19)
      : "unknown",
    slot: Number(tx.slot ?? 0),
    side,
    tokenMint: mainMint,
    solAmount: absSol,
    tokenAmount: absTokens,
    priceSol: absSol / absTokens,
    signature: sig ? `${sig.slice(0, 8)}...` : "",
  };
}

async function resolveSymbols(mints: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(mints)];
  const map = new Map<string, string>();
  if (unique.length === 0) return map;

  try {
    const assets: any = await helius.getAssetBatch({
      ids: unique,
      options: { showFungible: true },
    });
    const list: any[] = Array.isArray(assets) ? assets : [];
    for (const asset of list) {
      const symbol =
        asset?.token_info?.symbol ??
        asset?.content?.metadata?.symbol ??
        "";
      if (asset?.id && symbol) {
        map.set(asset.id, symbol);
      }
    }
  } catch {
    // Fall back to shortened mint addresses if DAS lookup fails
  }
  return map;
}

async function estimateCopySlippage(
  mint: string,
  kolSlot: number,
  kolPriceSol: number
): Promise<string> {
  try {
    const res: any = await helius.getTransactionsForAddress([
      mint,
      {
        transactionDetails: "full",
        limit: 15,
        sortOrder: "asc",
        maxSupportedTransactionVersion: 1,
        filters: {
          status: "succeeded",
          slot: { gt: kolSlot, lte: kolSlot + SLOT_WINDOW },
        },
      },
    ]);

    const txs: any[] = Array.isArray(res) ? res : res?.data ?? [];
    const followPrices: number[] = [];

    for (const tx of txs) {
      const signer = getAccountKeys(tx)[0];
      if (!signer) continue;
      const swap = parseSwap(tx, signer);
      if (swap && swap.side === "BUY" && swap.tokenMint === mint && swap.priceSol > 0) {
        followPrices.push(swap.priceSol);
      }
    }

    if (followPrices.length === 0) return "n/a";
    const avgFollow =
      followPrices.reduce((sum, p) => sum + p, 0) / followPrices.length;
    const pct = ((avgFollow - kolPriceSol) / kolPriceSol) * 100;
    return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% (${followPrices.length})`;
  } catch {
    return "err";
  }
}

async function main(wallet: string) {
  console.log(`Auditing last ${limit} balance-changing txs for: ${wallet}...`);

  const response: any = await helius.getTransactionsForAddress([
    wallet,
    {
      transactionDetails: "full",
      limit,
      maxSupportedTransactionVersion: 1,
      filters: {
        tokenAccounts: "balanceChanged",
        status: "succeeded",
      },
    },
  ]);

  const txs: any[] = Array.isArray(response) ? response : response?.data ?? [];
  console.log(`Fetched ${txs.length} transactions from Helius.`);

  const rawSwaps = txs
    .map((tx) => parseSwap(tx, wallet))
    .filter((s): s is Omit<ParsedSwap, "symbol" | "copySlippagePct"> => s !== null);

  if (rawSwaps.length === 0) {
    if (txs.length > 0) {
      const sample = txs[0];
      const keys = getAccountKeys(sample);
      console.log("Sample tx keys count:", keys.length);
      console.log("Wallet found in keys?:", keys.includes(wallet));
      console.log("Sample preTokenBalances:", sample?.meta?.preTokenBalances?.length ?? 0);
      console.log("Sample postTokenBalances:", sample?.meta?.postTokenBalances?.length ?? 0);
    }
    console.log("No SOL-to-token swaps found. Try passing --limit 50.");
    return;
  }

  const symbols = await resolveSymbols(rawSwaps.map((s) => s.tokenMint));

  // Only run post-slot slippage lookups on the first 5 BUYs to stay gentle on RPC credits
  let buyLookups = 0;
  for (const s of rawSwaps) {
    let copySlippagePct = "-";
    if (s.side === "BUY" && buyLookups < 5) {
      buyLookups++;
      copySlippagePct = await estimateCopySlippage(s.tokenMint, s.slot, s.priceSol);
    }

    const tokenLabel = symbols.get(s.tokenMint) ?? `${s.tokenMint.slice(0, 6)}...`;
    const priceStr =
      s.tokenAmount > 0 && Number.isFinite(s.priceSol)
        ? s.priceSol.toFixed(9)
        : "n/a";

    console.log(
      `${s.side} | ${tokenLabel} | ${s.solAmount.toFixed(4)} SOL | ${s.tokenAmount.toLocaleString("en-US", { maximumFractionDigits: 2 })} tokens | price: ${priceStr} SOL | slip(1-5s): ${copySlippagePct}`
    );
  }
}

main(targetWallet).catch(console.error);
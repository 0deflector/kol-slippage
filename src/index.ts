// KOL-SLIPPAGE - Copyright (C) 2026 @0Deflector
// Licensed under GNU GPLv3 - see LICENSE file.

import "dotenv/config";
import { createHelius } from "helius-sdk";

const apiKey = process.env.HELIUS_API_KEY;
if (!apiKey) {
  throw new Error("Missing HELIUS_API_KEY in .env file");
}

const targetWallet = process.argv[2];

const helius = createHelius({ apiKey });

async function main() {
  if (!targetWallet) {
    throw new Error("Usage: npx tsx src/index.ts <SOLANA_WALLET_ADDRESS>");
  }

  console.log(`Checking transactions for: ${targetWallet}...`);

  const history = await helius.getTransactionsForAddress([
    targetWallet,
    {
      transactionDetails: "full",
      limit: 5,
      maxSupportedTransactionVersion: 1,
      filters: {
        tokenAccounts: "balanceChanged",
        status: "succeeded",
      },
    },
  ]);

  console.log(JSON.stringify(history, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
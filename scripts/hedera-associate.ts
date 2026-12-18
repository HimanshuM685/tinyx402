/**
 * Associate every Google wallet's Hedera account with USDC (idempotent). Normally this happens on
 * the user's next visit; run this to fix existing accounts right away.
 *   pnpm hedera:associate      (needs DATABASE_URL, WALLET_ENCRYPTION_KEY, HEDERA_OPERATOR_ID/KEY)
 * Each association is a Hedera transaction paid by the operator (a fraction of a cent of HBAR).
 */
import { isNotNull } from "drizzle-orm";
import { db } from "../lib/db";
import { wallets } from "../lib/schema";
import { decrypt } from "../lib/wallet";
import { associateUsdc, hederaDisabledReason, userHederaKey } from "../lib/hedera-account";

async function main() {
  if (!db) throw new Error("DATABASE_URL is not set");
  const off = hederaDisabledReason();
  if (off) throw new Error(off);
  const rows = await db
    .select({ userId: wallets.userId, accountId: wallets.hederaAccountId, encryptedKey: wallets.encryptedKey })
    .from(wallets)
    .where(isNotNull(wallets.hederaAccountId));
  let failed = 0;
  for (const r of rows) {
    try {
      await associateUsdc(r.accountId!, userHederaKey(decrypt(r.encryptedKey, r.userId)));
      console.log(`  ok    ${r.accountId} associated with USDC`);
    } catch (e) {
      failed++;
      console.log(`  FAIL  ${r.accountId}: ${(e as Error).message}`);
    }
  }
  console.log(`${rows.length - failed}/${rows.length} accounts ready for USDC.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});

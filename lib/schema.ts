import { pgTable, uuid, text, integer, jsonb, timestamp, index } from "drizzle-orm/pg-core";

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    endpoint: text("endpoint").notNull(),
    payer: text("payer"),
    amount: text("amount").notNull(),
    // Asset address `amount` is denominated in; null = the chain's primary asset (rows before HBAR).
    asset: text("asset"),
    txHash: text("tx_hash"),
    network: text("network").notNull(),
    status: integer("status").notNull(),
    input: jsonb("input"),
    output: jsonb("output"),
    durationMs: integer("duration_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("runs_payer_idx").on(t.payer), index("runs_created_idx").on(t.createdAt)],
);

// Platform wallets: one per Google user, key encrypted with WALLET_ENCRYPTION_KEY (lib/wallet.ts).
export const wallets = pgTable("wallets", {
  userId: text("user_id").primaryKey(),
  address: text("address").notNull().unique(),
  encryptedKey: text("encrypted_key").notNull(),
  // The same secp256k1 key also owns a Hedera account (lib/hedera-account.ts). Null until created.
  hederaAccountId: text("hedera_account_id").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

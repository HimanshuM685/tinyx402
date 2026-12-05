import "server-only";
/**
 * Hedera accounts for Google users' platform wallets.
 *
 * The platform wallet's key is secp256k1 — exactly what a Hedera ECDSA account uses. So the SAME
 * key owns a Hedera account, created on-chain with that key as its EVM alias: the user keeps one
 * key and one 0x address, and gains a 0.0.x id. The account is created with unlimited automatic
 * token associations, so USDC can be sent to it straight away with no association step.
 *
 * Like the EVM side (lib/wallet.ts), the key only ever signs one thing here: a plain transfer of
 * an allowlisted asset to this deployment's HEDERA_PAY_TO, capped, naming the facilitator's
 * advertised fee payer. The server builds that transaction itself; the client only names terms.
 */
import { and, eq, isNull } from "drizzle-orm";
import {
  AccountCreateTransaction,
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  TokenId,
  TransactionId,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import { db } from "./db";
import { wallets } from "./schema";
import { decrypt, MAX_PLATFORM_PAYMENT } from "./wallet";
import { CHAINS, NETWORKS, assetsOf, isNetwork, type Network } from "./chains";
import { facilitatorUrlFor, payToFor } from "./chain-guard";
import { toTinybars } from "./pricing";

const HEDERA = NETWORKS.filter((n) => CHAINS[n].kind === "hedera");

/** DER (302…), or raw hex: ECDSA by default (portal default), ED25519 with *_KEY_TYPE=ed25519. */
export function parseHederaKey(k: string, type?: string) {
  const hex = k.trim().replace(/^0x/, "");
  if (hex.startsWith("30")) return PrivateKey.fromStringDer(hex);
  return type === "ed25519" ? PrivateKey.fromStringED25519(hex) : PrivateKey.fromStringECDSA(hex);
}

/** The platform wallet's EVM key (viem hex) as a Hedera ECDSA key. */
export const userHederaKey = (evmPk: string) => PrivateKey.fromStringECDSA(evmPk.replace(/^0x/, ""));

const clientFor = (n: Network) => {
  const c = CHAINS[n];
  if (c.kind !== "hedera") throw new Error(`${n} is not a Hedera network`);
  return c.ledger === "mainnet" ? Client.forMainnet() : Client.forTestnet();
};

/** Network a new account is created on: the first Hedera chain in the registry (testnet today). */
const homeNetwork = (): Network | undefined => HEDERA[0];

export const hederaAccountsEnabled = () => hederaDisabledReason() === null && !!homeNetwork();

/**
 * Why Google wallets get no Hedera account on this deployment, or null when they do. Creating an
 * account is a paid transaction, so an existing funded testnet account (the operator) must pay.
 */
export function hederaDisabledReason(): string | null {
  if (!homeNetwork()) return null; // no Hedera chain at all: nothing to explain
  const missing = ["HEDERA_OPERATOR_ID", "HEDERA_OPERATOR_KEY"].filter((k) => !process.env[k]?.trim());
  if (!missing.length) return null;
  return `Hedera accounts are off on this deployment: ${missing.join(" / ")} (a funded Hedera testnet account that pays for account creation) ${missing.length > 1 ? "are" : "is"} not set.`;
}

/**
 * The user's Hedera account id, creating it on-chain on first call. Returns null when this
 * deployment has no operator account configured. The operator pays the creation fee.
 */
export async function ensureHederaAccount(userId: string): Promise<string | null> {
  if (!db) throw new Error("DATABASE_URL is not set");
  const [row] = await db
    .select({ hederaAccountId: wallets.hederaAccountId, encryptedKey: wallets.encryptedKey })
    .from(wallets)
    .where(eq(wallets.userId, userId));
  if (!row) throw new Error("no platform wallet");
  if (row.hederaAccountId) return row.hederaAccountId;
  if (!hederaAccountsEnabled()) return null;

  const key = userHederaKey(decrypt(row.encryptedKey, userId));
  const operatorId = AccountId.fromString(process.env.HEDERA_OPERATOR_ID!);
  const operatorKey = parseHederaKey(process.env.HEDERA_OPERATOR_KEY!, process.env.HEDERA_OPERATOR_KEY_TYPE);
  const client = clientFor(homeNetwork()!).setOperator(operatorId, operatorKey);
  let created: string;
  try {
    try {
      const res = await new AccountCreateTransaction()
        .setECDSAKeyWithAlias(key.publicKey) // owned by the user's key; its 0x address is the alias
        .setMaxAutomaticTokenAssociations(-1) // unlimited: USDC lands without an association step
        .setInitialBalance(new Hbar(0))
        .setAccountMemo("tinyx402 platform wallet")
        .execute(client);
      const receipt = await res.getReceipt(client);
      if (!receipt.accountId) throw new Error("account creation returned no account id");
      created = receipt.accountId.toString();
    } catch (e) {
      // Name the operator: a wrong key (INVALID_SIGNATURE) or an empty one
      // (INSUFFICIENT_PAYER_BALANCE) is a config problem, and this is where it surfaces.
      const status = (e as { status?: { toString(): string } }).status?.toString() ?? (e as Error).message;
      throw new Error(`operator ${operatorId} could not create the Hedera account: ${status}`, { cause: e });
    }
  } finally {
    client.close();
  }

  // ponytail: two concurrent first visits each create an account; the loser's is orphaned (a few
  // cents of testnet HBAR) instead of taking a lock. Add an advisory lock if that ever matters.
  const [stored] = await db
    .update(wallets)
    .set({ hederaAccountId: created })
    .where(and(eq(wallets.userId, userId), isNull(wallets.hederaAccountId)))
    .returning({ id: wallets.hederaAccountId });
  if (stored?.id) return stored.id;
  const [winner] = await db.select({ id: wallets.hederaAccountId }).from(wallets).where(eq(wallets.userId, userId));
  return winner?.id ?? created;
}

// ---- signing ----

export type HederaAuthRequest = { network: string; asset: string; amount: string; payTo: string; feePayer: string };

const feePayers = new Map<Network, { at: number; value: string }>();
/** The fee payer the facilitator advertises in /supported (cached 5 min). */
export async function advertisedFeePayer(n: Network): Promise<string> {
  const hit = feePayers.get(n);
  if (hit && Date.now() - hit.at < 300_000) return hit.value;
  const res = await fetch(`${facilitatorUrlFor(n)}/supported`, { signal: AbortSignal.timeout(10_000) });
  const body = (await res.json()) as { kinds?: { network: string; extra?: { feePayer?: string } }[] };
  const value = body.kinds?.find((k) => k.network === n)?.extra?.feePayer;
  if (!value) throw new Error(`facilitator advertises no fee payer for ${n}`);
  feePayers.set(n, { at: Date.now(), value });
  return value;
}

/**
 * Policy: a Hedera network we serve, our HEDERA_PAY_TO only, an allowlisted asset, capped (the
 * same USD cap as the EVM side, converted for HBAR), and the facilitator's own fee payer — so a
 * caller can never steer the user's key at another recipient or another fee account.
 */
export function checkHederaAuthorization(req: HederaAuthRequest, payTo: string, feePayer: string) {
  if (!isNetwork(req.network) || CHAINS[req.network].kind !== "hedera") return { error: "not a Hedera network" };
  const network = req.network;
  if (req.payTo !== payTo) return { error: "can only pay this deployment's HEDERA_PAY_TO" };
  if (req.feePayer !== feePayer) return { error: "feePayer is not the facilitator's advertised fee payer" };
  const asset = assetsOf(network).find((a) => a.address === req.asset);
  if (!asset) return { error: "asset not allowed" };
  if (!/^\d+$/.test(String(req.amount))) return { error: "amount must be an integer string" };
  const amount = BigInt(req.amount);
  const cap = asset.address === "0.0.0" ? BigInt(toTinybars(String(MAX_PLATFORM_PAYMENT))) : MAX_PLATFORM_PAYMENT;
  if (amount <= BigInt(0) || amount > cap) return { error: `amount must be 1..${cap} base units` };
  return { network, asset: asset.address, amount, payTo, feePayer };
}

type Checked = Exclude<ReturnType<typeof checkHederaAuthorization>, { error: string }>;

/** Same transaction @x402/hedera's createClientHederaSigner builds, signed with the user's key. */
export async function buildSignedTransfer(key: PrivateKey, from: string, t: Checked): Promise<string> {
  const me = AccountId.fromString(from);
  const to = AccountId.fromString(t.payTo);
  const tx = new TransferTransaction();
  if (t.asset === "0.0.0") {
    tx.addHbarTransfer(me, Hbar.fromTinybars((-t.amount).toString()));
    tx.addHbarTransfer(to, Hbar.fromTinybars(t.amount.toString()));
  } else {
    const token = TokenId.fromString(t.asset);
    tx.addTokenTransfer(token, me, -t.amount);
    tx.addTokenTransfer(token, to, t.amount);
  }
  tx.setTransactionId(TransactionId.generate(AccountId.fromString(t.feePayer)));
  const client = clientFor(t.network);
  try {
    tx.freezeWith(client);
  } finally {
    client.close();
  }
  const signed = await tx.sign(key);
  return Buffer.from(signed.toBytes()).toString("base64");
}

export async function signHederaPayment(userId: string, req: HederaAuthRequest) {
  if (!db) throw new Error("DATABASE_URL is not set");
  const [row] = await db
    .select({ hederaAccountId: wallets.hederaAccountId, encryptedKey: wallets.encryptedKey })
    .from(wallets)
    .where(eq(wallets.userId, userId));
  if (!row?.hederaAccountId) return { error: "no Hedera account yet" };
  if (!isNetwork(req?.network) || CHAINS[req.network].kind !== "hedera") return { error: "not a Hedera network" };
  const checked = checkHederaAuthorization(req, payToFor(req.network), await advertisedFeePayer(req.network));
  if ("error" in checked) return checked;
  const transaction = await buildSignedTransfer(userHederaKey(decrypt(row.encryptedKey, userId)), row.hederaAccountId, checked);
  return { transaction };
}

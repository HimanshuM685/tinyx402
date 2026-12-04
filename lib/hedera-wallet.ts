"use client";
/**
 * Hedera browser wallet (HashPack, Kabila, Blade… anything speaking Hedera WalletConnect).
 *
 * Hedera can't be paid from MetaMask: the payer signs a Hedera TransferTransaction, not EIP-712.
 * Hedera wallets only connect over WalletConnect, so this is the one place the app needs
 * NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID. EVM chains stay injected-only (lib/wagmi.ts).
 *
 * Everything heavy is imported lazily: WalletConnect + the Hiero SDK are only downloaded when
 * someone actually picks Hedera.
 */
import type { ClientHederaSigner } from "@x402/hedera";
import { CHAINS } from "./chains";

export const WC_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || "";

type Requirements = Parameters<ClientHederaSigner["createPartiallySignedTransferTransaction"]>[0];
type Signed = { toBytes(): Uint8Array };
export type HederaConnection = {
  accountId: string;
  signTransaction(tx: unknown): Promise<Signed>;
  disconnect(): Promise<void>;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let connector: any = null;

async function getConnector() {
  if (!WC_PROJECT_ID) throw new Error("Hedera wallets need NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID (free at cloud.reown.com)");
  if (connector) return connector;
  const [{ DAppConnector, HederaChainId, HederaJsonRpcMethod, HederaSessionEvent }, { LedgerId }] = await Promise.all([
    import("@hashgraph/hedera-wallet-connect"),
    import("@hiero-ledger/sdk"),
  ]);
  const c = new DAppConnector(
    { name: "tinyx402", description: "Pay-per-request web APIs over x402", url: window.location.origin, icons: [`${window.location.origin}/icon.svg`] },
    LedgerId.TESTNET,
    WC_PROJECT_ID,
    Object.values(HederaJsonRpcMethod),
    [HederaSessionEvent.ChainChanged, HederaSessionEvent.AccountsChanged],
    [HederaChainId.Testnet],
  );
  await c.init({ logger: "error" });
  connector = c;
  return c;
}

function wrap(c: typeof connector): HederaConnection | null {
  const s = c?.signers?.[0];
  if (!s) return null;
  return {
    accountId: s.getAccountId().toString(),
    signTransaction: (tx) => s.signTransaction(tx),
    disconnect: async () => {
      await c.disconnectAll().catch(() => {});
    },
  };
}

/** Session left over from a previous visit, if WalletConnect still has one. Never opens a modal. */
export async function restoreHedera(): Promise<HederaConnection | null> {
  if (!WC_PROJECT_ID) return null;
  return wrap(await getConnector());
}

/** Opens the WalletConnect modal (QR / HashPack extension) and returns the paired account. */
export async function connectHedera(): Promise<HederaConnection> {
  const c = await getConnector();
  await c.openModal();
  const conn = wrap(c);
  if (!conn) throw new Error("The wallet returned no account");
  return conn;
}

const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

/**
 * x402 ClientHederaSigner backed by a WalletConnect wallet. Builds the same transfer as
 * @x402/hedera's createClientHederaSigner (−amount payer, +amount payTo, transaction id generated
 * from the facilitator's fee payer so it pays the fee), but pinned to ONE node: a WalletConnect
 * wallet signs a single node's body, and the facilitator submits to that node.
 */
export function hederaSigner(conn: HederaConnection): ClientHederaSigner {
  return {
    accountId: conn.accountId,
    async createPartiallySignedTransferTransaction(req: Requirements) {
      const { AccountId, Hbar, TokenId, TransactionId, TransferTransaction } = await import("@hiero-ledger/sdk");
      const feePayer = req.extra?.feePayer;
      if (typeof feePayer !== "string") throw new Error("402 is missing extra.feePayer (facilitator unreachable?)");
      const amount = BigInt(req.amount);
      if (amount <= BigInt(0)) throw new Error("amount must be greater than zero");
      const me = AccountId.fromString(conn.accountId);
      const payTo = AccountId.fromString(req.payTo);
      const tx = new TransferTransaction();
      if (req.asset === "0.0.0") {
        tx.addHbarTransfer(me, Hbar.fromTinybars((-amount).toString()));
        tx.addHbarTransfer(payTo, Hbar.fromTinybars(amount.toString()));
      } else {
        const token = TokenId.fromString(req.asset);
        tx.addTokenTransfer(token, me, -amount);
        tx.addTokenTransfer(token, payTo, amount);
      }
      // Testnet consensus nodes 0.0.3–0.0.9; spread load rather than always hitting 0.0.3.
      const node = AccountId.fromString(`0.0.${3 + Math.floor(Math.random() * 7)}`);
      tx.setTransactionId(TransactionId.generate(AccountId.fromString(feePayer)));
      tx.setNodeAccountIds([node]);
      tx.freeze();
      const signed = await conn.signTransaction(tx);
      return toBase64(signed.toBytes());
    },
  };
}

/** Payer balances from the mirror node: HBAR (tinybars) and USDC (base units, null = not associated). */
export async function hederaBalances(accountId: string) {
  const c = CHAINS["hedera:testnet"];
  const get = (path: string) => fetch(`${c.mirrorNode}${path}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [acct, tokens] = await Promise.all([
    get(`/api/v1/accounts/${accountId}`),
    get(`/api/v1/accounts/${accountId}/tokens?token.id=${c.asset.address}`),
  ]);
  const tok = tokens?.tokens?.[0];
  return {
    hbar: acct?.balance?.balance != null ? BigInt(acct.balance.balance) : undefined,
    usdc: tok ? BigInt(tok.balance) : null,
  };
}

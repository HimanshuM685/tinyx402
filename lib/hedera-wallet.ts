"use client";
/**
 * Hedera browser wallet (HashPack, Kabila, Blade… anything speaking Hedera WalletConnect).
 *
 * Hedera can't be paid from MetaMask: the payer signs a Hedera TransferTransaction, not EIP-712.
 * Hedera wallets only connect over WalletConnect, so this is the one place the app needs
 * NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID. EVM chains stay injected-only (lib/wagmi.ts).
 *
 * Everything heavy is imported lazily: WalletConnect + the Hiero SDK are only downloaded when
 * someone actually picks Hedera. The package's deep `dist/lib/*` paths are imported, not its root:
 * the root barrel also re-exports the Reown AppKit adapter and the wallet-side WalletKit + ethers,
 * several MB this dApp never uses.
 */
import type { ClientHederaSigner } from "@x402/hedera";
import { CHAINS, isHbarAsset, type HederaChainConfig } from "./chains";

export const WC_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || "";

type Requirements = Parameters<ClientHederaSigner["createPartiallySignedTransferTransaction"]>[0];
type Signed = { toBytes(): Uint8Array };
export type HederaConnection = {
  accountId: string;
  signTransaction(tx: unknown): Promise<Signed>;
  disconnect(): Promise<void>;
};

const hederaCfg = (): HederaChainConfig => CHAINS["hedera:testnet"];

/* eslint-disable @typescript-eslint/no-explicit-any */
type Connector = any;
type Signer = { topic: string; getAccountId(): { toString(): string }; signTransaction(tx: any): Promise<Signed> };
/* eslint-enable @typescript-eslint/no-explicit-any */

// The in-flight promise is cached, not the finished connector: concurrent callers (StrictMode's
// double effect, Connect clicked while restore is pending) share one SignClient. A failed init is
// dropped so the next call retries instead of reusing a connector with no client.
let connector: Promise<Connector> | null = null;

function getConnector(): Promise<Connector> {
  if (!WC_PROJECT_ID) return Promise.reject(new Error("Hedera wallets need NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID (free at cloud.reown.com)"));
  connector ??= (async () => {
    const c = hederaCfg();
    const [{ DAppConnector }, { HederaChainId, HederaJsonRpcMethod, HederaSessionEvent }, { LedgerId }] = await Promise.all([
      import("@hashgraph/hedera-wallet-connect/dist/lib/dapp"),
      import("@hashgraph/hedera-wallet-connect/dist/lib/shared"),
      import("@hiero-ledger/sdk"),
    ]);
    const dc = new DAppConnector(
      { name: "tinyx402", description: "Pay-per-request web APIs over x402", url: window.location.origin, icons: [`${window.location.origin}/icon.svg`] },
      LedgerId.fromString(c.ledger),
      WC_PROJECT_ID,
      Object.values(HederaJsonRpcMethod),
      [HederaSessionEvent.ChainChanged, HederaSessionEvent.AccountsChanged],
      [c.ledger === "mainnet" ? HederaChainId.Mainnet : HederaChainId.Testnet],
    );
    await dc.init({ logger: "error" });
    // init() catches and only logs its own errors; without a client nothing else can work.
    if (!dc.walletConnectClient) throw new Error("Could not reach WalletConnect. Check your connection and try again.");
    return dc;
  })().catch((e) => {
    connector = null;
    throw e;
  });
  return connector;
}

function wrap(c: Connector, s: Signer | undefined): HederaConnection | null {
  if (!s) return null;
  return {
    accountId: s.getAccountId().toString(),
    signTransaction: (tx) => s.signTransaction(tx),
    disconnect: async () => {
      // disconnectAll only clears `signers` after its network round-trips, so a restore in the
      // meantime would bring the dying session back. Drop them first.
      c.signers = [];
      await c.disconnectAll().catch(() => {});
    },
  };
}

/** Session left over from a previous visit, if WalletConnect still has one. Never opens a modal. */
export async function restoreHedera(): Promise<HederaConnection | null> {
  if (!WC_PROJECT_ID) return null;
  const c = await getConnector();
  return wrap(c, c.signers?.[0]);
}

/** Opens the WalletConnect modal (QR / HashPack extension) and returns the account just paired. */
export async function connectHedera(): Promise<HederaConnection> {
  const c = await getConnector();
  // throwErrorOnReject: closing the modal rejects now, instead of hanging until the proposal expires.
  const session = await c.openModal(undefined, true);
  const conn = wrap(c, (c.signers as Signer[]).find((s) => s.topic === session.topic));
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
      if (isHbarAsset(req.asset)) {
        tx.addHbarTransfer(me, Hbar.fromTinybars((-amount).toString()));
        tx.addHbarTransfer(payTo, Hbar.fromTinybars(amount.toString()));
      } else {
        const token = TokenId.fromString(req.asset);
        tx.addTokenTransfer(token, me, -amount);
        tx.addTokenTransfer(token, payTo, amount);
      }
      // Spread load across the chain's nodes rather than always hitting the first.
      const nodes = hederaCfg().nodes;
      const node = AccountId.fromString(nodes[Math.floor(Math.random() * nodes.length)]);
      tx.setTransactionId(TransactionId.generate(AccountId.fromString(feePayer)));
      tx.setNodeAccountIds([node]);
      tx.freeze();
      const signed = await conn.signTransaction(tx);
      return toBase64(signed.toBytes());
    },
  };
}

/**
 * Payer balances from the mirror node: HBAR (tinybars) and USDC (base units, null = not associated).
 * Throws when the mirror node can't answer, so a 429/5xx reads as "unknown", never "not associated".
 */
export async function hederaBalances(accountId: string) {
  const c = hederaCfg();
  const get = async (path: string) => {
    const r = await fetch(`${c.mirrorNode}${path}`);
    if (!r.ok) throw new Error(`Mirror node HTTP ${r.status}`);
    return r.json();
  };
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

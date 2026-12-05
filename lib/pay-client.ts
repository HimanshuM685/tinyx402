"use client";
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import type { WalletClient } from "viem";
import type { ClientHederaSigner } from "@x402/hedera";
import { CHAINS, networkOfChainId, type EvmNetwork, type Network } from "./chains";

export type PayEvent =
  | { kind: "request"; url: string; method: string; paid: boolean }
  | { kind: "payment-required"; requirements: unknown }
  | { kind: "signing"; amount: string; payTo: string }
  | { kind: "signed" }
  | { kind: "response"; status: number; ms: number }
  | { kind: "settled"; transaction: string; payer?: string; network: string }
  | { kind: "error"; message: string };

export type Settlement = { transaction: string; payer?: string; network: string; success: boolean };

type TypedData = { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> };
export type PaySigner = { address: `0x${string}`; sign: (m: TypedData) => Promise<`0x${string}`> };

/** Connected browser wallet (wagmi). */
export function walletSigner(wallet: WalletClient): PaySigner {
  const account = wallet.account!;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { address: account.address, sign: (m) => wallet.signTypedData({ account, ...(m as any) }) };
}

/** Google-login platform wallet: the server signs (EIP-3009 to PAY_TO only, see lib/wallet.ts). */
export function platformSigner(address: `0x${string}`): PaySigner {
  return {
    address,
    async sign(m) {
      if (m.primaryType !== "TransferWithAuthorization") throw new Error("Platform wallet only signs EIP-3009 payments");
      // Read the chain off the domain x402 actually built, so it can never disagree with the
      // payment being signed. The server still rebuilds every domain field from its own registry.
      const network = networkOfChainId(m.domain.chainId);
      if (!network) throw new Error(`Platform wallet does not support chain ${String(m.domain.chainId)}`);
      const { to, value, validAfter, validBefore, nonce } = m.message;
      const res = await fetch("/api/wallet/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to, value: String(value), validAfter: String(validAfter), validBefore: String(validBefore), nonce, network }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || !out.signature) throw new Error(out.error || `Platform wallet signing failed (HTTP ${res.status})`);
      return out.signature;
    },
  };
}

/**
 * Google-login platform wallet on Hedera: the same key owns a 0.0.x account. The server builds and
 * signs the TransferTransaction (payTo, asset, cap and fee payer are checked there, see
 * lib/hedera-account.ts); the browser only names the terms the 402 asked for.
 */
export function platformHederaSigner(accountId: string): ClientHederaSigner {
  return {
    accountId,
    async createPartiallySignedTransferTransaction(req) {
      const res = await fetch("/api/wallet/sign-hedera", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ network: req.network, asset: req.asset, amount: String(req.amount), payTo: req.payTo, feePayer: req.extra?.feePayer }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || !out.transaction) throw new Error(out.error || `Platform wallet signing failed (HTTP ${res.status})`);
      return out.transaction;
    },
  };
}

/**
 * Browser x402 client: signer -> EIP-3009 signature -> retried request.
 * The signer only signs typed data; the facilitator pays gas.
 */
export function createPaidFetch(payer: PaySigner, network: EvmNetwork, onEvent: (e: PayEvent) => void, maxAmountPerPayment = "250000") {
  const signer = {
    address: payer.address,
    async signTypedData(m: TypedData) {
      onEvent({ kind: "signing", amount: String(m.message.value ?? ""), payTo: String(m.message.to ?? "") });
      const sig = await payer.sign(m);
      onEvent({ kind: "signed" });
      return sig;
    },
  };

  const tracingFetch = tracing(onEvent);

  // Only the chosen chain is registered: the 402 offers both, and this is what makes the
  // user's pick binding rather than letting the SDK settle on whichever it tries first.
  return wrapFetchWithPaymentFromConfig(tracingFetch, {
    schemes: [{ network, client: new ExactEvmScheme(signer) }],
    spendControls: {
      allowedAssets: [{ network, asset: CHAINS[network].asset.address, maxAmountPerPayment }],
    },
  });
}

/** fetch that reports each request/response (and the decoded 402 terms) to the playground log. */
function tracing(onEvent: (e: PayEvent) => void): typeof fetch {
  return async (input, init) => {
    const req = new Request(input, init);
    const paid = req.headers.has("PAYMENT-SIGNATURE") || req.headers.has("X-PAYMENT");
    onEvent({ kind: "request", url: req.url, method: req.method, paid });
    const t = performance.now();
    const res = await fetch(req);
    onEvent({ kind: "response", status: res.status, ms: Math.round(performance.now() - t) });
    if (res.status === 402) {
      const h = res.headers.get("PAYMENT-REQUIRED");
      if (h) {
        try {
          onEvent({ kind: "payment-required", requirements: decodePaymentRequiredHeader(h) });
        } catch {}
      }
    }
    return res;
  };

}

/**
 * Hedera x402 client: WalletConnect wallet signs a TransferTransaction naming the facilitator as
 * fee payer. `asset` is the one the user picked (USDC or HBAR): only it is allowlisted, so the
 * pick is binding even though the 402 offers both. Lazy: pulls in @x402/hedera only when used.
 */
export async function createHederaPaidFetch(
  signer: ClientHederaSigner,
  network: Network,
  onEvent: (e: PayEvent) => void,
  asset: { address: string; maxAmountPerPayment: string },
) {
  const { ExactHederaScheme } = await import("@x402/hedera/exact/client");
  const traced: ClientHederaSigner = {
    accountId: signer.accountId,
    async createPartiallySignedTransferTransaction(req) {
      onEvent({ kind: "signing", amount: String(req.amount), payTo: String(req.payTo) });
      const tx = await signer.createPartiallySignedTransferTransaction(req);
      onEvent({ kind: "signed" });
      return tx;
    },
  };
  return wrapFetchWithPaymentFromConfig(tracing(onEvent), {
    schemes: [{ network, client: new ExactHederaScheme(traced) }],
    spendControls: { allowedAssets: [{ network, asset: asset.address, maxAmountPerPayment: asset.maxAmountPerPayment }] },
  });
}

export function readSettlement(res: Response): Settlement | null {
  const h = res.headers.get("PAYMENT-RESPONSE") || res.headers.get("X-PAYMENT-RESPONSE");
  if (!h) return null;
  try {
    return decodePaymentResponseHeader(h) as Settlement;
  } catch {
    return null;
  }
}

// ---- local run history (dashboard) ----
export type LocalRun = {
  id: string;
  at: number;
  endpoint: string;
  /** Base units of `asset`. */
  amount: string;
  /** Asset address paid in. Absent in older records: the chain's primary asset, priced in USD base units. */
  asset?: string;
  /** Absent in records written before multi-chain; those were all Whitechain. See LEGACY_NETWORK. */
  network?: Network;
  status: number;
  ms: number;
  payer?: string;
  tx?: string;
  input: unknown;
  output?: unknown;
};
const KEY = "tinyx402.runs.v1";

/** Runs stored before multi-chain carry no network, and every one of them was Whitechain. */
export const LEGACY_NETWORK: Network = "eip155:1874";

export function loadRuns(): LocalRun[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]");
  } catch {
    return [];
  }
}
export function saveRun(r: LocalRun) {
  try {
    const out = JSON.stringify(r.output ?? null);
    const slim = { ...r, output: out.length > 20_000 ? { truncated: true, preview: out.slice(0, 2000) } : r.output };
    localStorage.setItem(KEY, JSON.stringify([slim, ...loadRuns()].slice(0, 200)));
  } catch {}
}
export function clearRuns() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}

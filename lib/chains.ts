import type { Chain } from "viem";
import { arcTestnet, whitechainSepolia } from "viem/chains";

/**
 * Every chain fact lives here. Nothing else may name a chain, an asset or a facilitator.
 *
 * Each chain has its own URL prefix (/api/<slug>/v1/...) and its own facilitator.
 * There is deliberately NO default network: the web app makes the user pick one, because
 * paying on the wrong chain is a mistake we would rather prevent than explain.
 */
export type EvmNetwork = "eip155:1874" | "eip155:5042002";
export type Network = EvmNetwork | "hedera:testnet";

type Asset = { address: string; decimals: number; symbol: string };

type BaseConfig = {
  label: string;
  /** URL segment: /api/<slug>/v1/search. The path decides the chain, so a caller can't be surprised. */
  slug: string;
  /** Default facilitator; lib/x402.ts applies the env override (server-side only). */
  facilitatorUrl: string;
  /** How a payer gets the asset. */
  faucet: { label: string; url?: string; note: string };
  /** Native/gas token, for the "you don't need this" line in the UI. */
  gasNote: string;
};

export type EvmChainConfig = BaseConfig & {
  kind: "evm";
  chain: Chain;
  asset: Asset & {
    address: `0x${string}`;
    /** EIP-712 domain the payer signs under. One wrong character and the signature recovers to another address. */
    extra: { name: string; version: string };
  };
};

/**
 * Hedera is not EVM: payers sign a Hedera TransferTransaction (@x402/hedera), accounts are 0.0.x
 * ids, assets are HTS token ids, and the facilitator is named in the transaction id as fee payer
 * (`extra.feePayer`, filled in from its /supported — nothing to configure, no signing domain).
 */
export type HederaChainConfig = BaseConfig & {
  kind: "hedera";
  ledger: "testnet" | "mainnet";
  /** The primary asset (USDC). `altAssets` are also offered in the same 402, after it. */
  asset: Asset;
  altAssets: Asset[];
  explorer: string;
  mirrorNode: string;
  /** Consensus nodes a browser-wallet payment may be pinned to (a WalletConnect wallet signs one node's body). */
  nodes: string[];
};

export type ChainConfig = EvmChainConfig | HederaChainConfig;

/**
 * Per-chain RPC/explorer overrides. NEXT_PUBLIC_* must be written out literally, not looked up
 * dynamically, because Next inlines them at build time. The unprefixed NEXT_PUBLIC_RPC_URL /
 * NEXT_PUBLIC_EXPLORER_URL / NEXT_PUBLIC_USDT_ADDRESS names predate multi-chain and still apply
 * to Whitechain only, so an existing deployment keeps working.
 */
const override = (chain: Chain, rpc?: string, explorer?: string): Chain => ({
  ...chain,
  rpcUrls: { ...chain.rpcUrls, default: { ...chain.rpcUrls.default, http: [rpc || chain.rpcUrls.default.http[0]] } },
  blockExplorers: {
    ...chain.blockExplorers,
    default: { ...chain.blockExplorers!.default, url: explorer || chain.blockExplorers!.default.url },
  },
});

export const CHAINS: Record<EvmNetwork, EvmChainConfig> & Record<"hedera:testnet", HederaChainConfig> = {
  "eip155:1874": {
    kind: "evm",
    chain: override(
      whitechainSepolia,
      process.env.NEXT_PUBLIC_WHITECHAIN_RPC_URL || process.env.NEXT_PUBLIC_RPC_URL,
      process.env.NEXT_PUBLIC_WHITECHAIN_EXPLORER_URL || process.env.NEXT_PUBLIC_EXPLORER_URL,
    ),
    label: "Whitechain Sepolia",
    slug: "whitechain",
    asset: {
      address: (process.env.NEXT_PUBLIC_WHITECHAIN_USDT_ADDRESS || process.env.NEXT_PUBLIC_USDT_ADDRESS || "0xcedfB56113143d55b2358b8CFbB0dEB5Ad2f55a7") as `0x${string}`,
      decimals: 6,
      symbol: "USDT",
      extra: { name: "Tether USD", version: "1" },
    },
    facilitatorUrl: "https://whitechain.007575.xyz",
    faucet: {
      label: "Ask for test USDT",
      note: "The test token's mint is owner-restricted, so it can't be self-minted. Ask the facilitator or token operator for an allocation.",
    },
    gasNote: "You don't need WBT — the facilitator pays the gas.",
  },
  "eip155:5042002": {
    // Circle L1. Native USDC reads 18 decimals; the ERC-20 view below is 6.
    kind: "evm",
    chain: override(arcTestnet, process.env.NEXT_PUBLIC_ARC_RPC_URL, process.env.NEXT_PUBLIC_ARC_EXPLORER_URL),
    label: "Arc Testnet",
    slug: "arc",
    asset: {
      // Predeploy, same address on both Arc networks, and NOT overridable: it has to match
      // @x402/evm's getDefaultAsset("eip155:5042002") or signatures verify to nobody.
      // selftest asserts the two agree.
      address: "0x3600000000000000000000000000000000000000",
      decimals: 6,
      symbol: "USDC",
      extra: { name: "USDC", version: "2" }, // version "2", not "1" — Circle's FiatToken signs with the ticker
    },
    facilitatorUrl: "https://arc.007575.xyz",
    faucet: {
      label: "Circle faucet",
      url: "https://faucet.circle.com",
      note: "Free test USDC. You need no second token — on Arc, gas is USDC too.",
    },
    gasNote: "Gas is USDC on Arc, and the facilitator pays it.",
  },
  "hedera:testnet": {
    kind: "hedera",
    ledger: "testnet",
    label: "Hedera Testnet",
    slug: "hedera",
    // Circle USDC, an HTS token. Payer and payTo must both be associated with it.
    asset: { address: "0.0.429274", decimals: 6, symbol: "USDC" },
    // Native HBAR, priced in tinybars at a fixed rate (lib/pricing.ts toTinybars).
    altAssets: [{ address: "0.0.0", decimals: 8, symbol: "HBAR" }],
    explorer: "https://hashscan.io/testnet",
    mirrorNode: "https://testnet.mirrornode.hedera.com",
    nodes: ["0.0.3", "0.0.4", "0.0.5", "0.0.6", "0.0.7", "0.0.8", "0.0.9"],
    facilitatorUrl: "https://hedera.007575.xyz",
    faucet: {
      label: "Circle faucet",
      url: "https://faucet.circle.com",
      note: "Create a testnet account at portal.hedera.com, associate it with USDC 0.0.429274, then mint test USDC at faucet.circle.com (Hedera Testnet).",
    },
    gasNote: "You need no HBAR to pay in USDC — the facilitator is the fee payer.",
  },
};

export const NETWORKS = Object.keys(CHAINS) as Network[];
export const EVM_NETWORKS = NETWORKS.filter((n): n is EvmNetwork => CHAINS[n].kind === "evm");
export const isEvm = (n: Network): n is EvmNetwork => CHAINS[n].kind === "evm";

/** Hedera account / token id, e.g. 0.0.5001. */
export const HEDERA_ID_RE = /^0\.0\.\d+$/;

/** Native HBAR's asset id in x402 requirements; priced in tinybars (lib/pricing.ts toTinybars). */
export const isHbarAsset = (address: string) => address === "0.0.0";

/** Every asset a chain's 402 offers, primary first. */
export const assetsOf = (n: Network): Asset[] => {
  const c = CHAINS[n];
  return c.kind === "hedera" ? [c.asset, ...c.altAssets] : [c.asset];
};

// NETWORKS.includes, not `n in CHAINS`: `in` walks the prototype chain, so "toString",
// "constructor" and "__proto__" all passed as networks and then blew up on CHAINS[n].
// This guard is the allowlist /api/wallet/sign signs against, so it has to be exact.
export const isNetwork = (n: unknown): n is Network => NETWORKS.includes(n as Network);

export const networkOfSlug = (slug: unknown): Network | undefined =>
  NETWORKS.find((n) => CHAINS[n].slug === slug);

/** "/v1/search" -> "/api/arc/v1/search". The only place a public API path is spelled out. */
export const apiPath = (n: Network, suffix: string) => `/api/${CHAINS[n].slug}${suffix}`;

/** Arc and Hedera reject anything under 0.01 USDC (`amount_below_minimum`); Whitechain has no floor. */
export const MIN_PAYMENT = BigInt(10_000);

export const explorerBase = (network: Network) => {
  const c = CHAINS[network];
  return c.kind === "hedera" ? c.explorer : c.chain.blockExplorers!.default.url;
};

/** Hedera ids look like 0.0.5001@1765000000.123456789; HashScan takes them as-is under /transaction. */
export const explorerTx = (hash: string, network: Network) =>
  CHAINS[network].kind === "hedera"
    ? `${explorerBase(network)}/transaction/${hash}`
    : `${explorerBase(network)}/tx/${hash}`;

export const explorerAddress = (address: string, network: Network) =>
  `${explorerBase(network)}/${CHAINS[network].kind === "hedera" ? "account" : "address"}/${address}`;

/** Base units -> display string, in the chain's primary asset unless `decimals` says otherwise. */
export const formatAmount = (base: string | bigint, network: Network, decimals = CHAINS[network].asset.decimals) =>
  (Number(base) / 10 ** decimals).toFixed(decimals).replace(/\.?0+$/, "");

/** `formatAmount` plus the ticker, e.g. "0.01 USDC". */
export const formatWithSymbol = (base: string | bigint, network: Network) =>
  `${formatAmount(base, network)} ${CHAINS[network].asset.symbol}`;

/** Reverse lookup for a signer that only has the EIP-712 domain's chainId. EVM only. */
export const networkOfChainId = (id: unknown): EvmNetwork | undefined =>
  EVM_NETWORKS.find((n) => CHAINS[n].chain.id === id);

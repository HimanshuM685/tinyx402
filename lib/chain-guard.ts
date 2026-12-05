import "server-only";
import { NextResponse } from "next/server";
import { CHAINS, HEDERA_ID_RE, NETWORKS, apiPath, isNetwork, networkOfSlug, type Network } from "./chains";

const PAY_TO_RE = { evm: /^0x[0-9a-fA-F]{40}$/, hedera: HEDERA_ID_RE } as const;

/**
 * Where a chain's payments land. EVM chains share PAY_TO_ADDRESS (0x…); Hedera has its own
 * HEDERA_PAY_TO, a plain 0.0.x account associated with USDC (the facilitator rejects aliases).
 */
export const payToRaw = (n: Network) =>
  (CHAINS[n].kind === "hedera" ? process.env.HEDERA_PAY_TO : process.env.PAY_TO_ADDRESS)?.trim() || "";
export const payToVar = (n: Network) => (CHAINS[n].kind === "hedera" ? "HEDERA_PAY_TO" : "PAY_TO_ADDRESS");
export const hasPayTo = (n: Network) => PAY_TO_RE[CHAINS[n].kind].test(payToRaw(n));
export function payToFor(n: Network): string {
  if (!hasPayTo(n)) {
    const want = CHAINS[n].kind === "hedera" ? "a 0.0.x Hedera account" : "a 0x EVM address";
    throw new Error(`${payToVar(n)} is not set to ${want} (needed for ${CHAINS[n].label})`);
  }
  return payToRaw(n);
}

/**
 * Which chains this deployment sells on, and how a URL's chain segment becomes one.
 *
 * Kept out of lib/x402.ts so the free follow-up routes can validate their chain segment without
 * pulling in the facilitator clients and resource server they never use.
 */

/**
 * Defaults to every chain whose pay-to is configured (so adding HEDERA_PAY_TO is what turns Hedera
 * on, and a deploy without it keeps running on the EVM chains). X402_NETWORKS overrides with an
 * explicit comma-separated list; a listed chain with no pay-to then fails loudly on first request.
 *
 * X402_NETWORK (singular) is the pre-multi-chain name and is deliberately IGNORED. It names a
 * single network in every old .env, so honouring it meant a deployment that added a chain never
 * advertised it and got no hint why — which is exactly how production ended up quoting USDT for
 * an Arc request. Ignored and called out rather than honoured or fatal.
 */
export const ADVERTISED: Network[] = (() => {
  if (process.env.X402_NETWORK) {
    console.warn(
      "[x402] X402_NETWORK is ignored (it predates multi-chain and pinned deployments to one " +
        "chain). Delete it; use X402_NETWORKS to advertise fewer chains on purpose.",
    );
  }
  const want = (process.env.X402_NETWORKS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!want.length) {
    const on = NETWORKS.filter(hasPayTo);
    const off = NETWORKS.filter((n) => !hasPayTo(n));
    if (off.length) console.warn(`[x402] Not advertising ${off.join(", ")}: ${[...new Set(off.map(payToVar))].join(" / ")} unset.`);
    // Nothing configured at all: advertise everything so the first request names the missing var.
    return on.length ? on : NETWORKS;
  }
  const bad = want.filter((n) => !isNetwork(n));
  if (bad.length) throw new Error(`X402_NETWORKS has unknown network(s): ${bad.join(", ")}. Known: ${NETWORKS.join(", ")}`);
  const missing = NETWORKS.filter((n) => !want.includes(n));
  if (missing.length) {
    console.warn(`[x402] Only advertising ${want.join(", ")} — ${missing.join(", ")} excluded by X402_NETWORKS.`);
  }
  return want as Network[];
})();

/**
 * The facilitator this deployment actually talks to for a chain, overridable for self-hosting:
 * <SLUG>_FACILITATOR_URL, e.g. ARC_FACILITATOR_URL. Server-side only, so the dynamic lookup is
 * fine (NEXT_PUBLIC_* would have to be literal). FACILITATOR_URL without a prefix predates
 * multi-chain and still applies to Whitechain.
 *
 * Everything that publishes a facilitator URL (openapi, llms.txt, the landing page) must read it
 * from here, or a self-hosted deployment advertises one facilitator and calls another.
 */
export const facilitatorUrlFor = (n: Network) =>
  process.env[`${CHAINS[n].slug.toUpperCase()}_FACILITATOR_URL`] ||
  (n === "eip155:1874" ? process.env.FACILITATOR_URL : undefined) ||
  CHAINS[n].facilitatorUrl;

/** The chain a request resolved to, handed to every paid handler so it can build its own URLs. */
export type ChainCtx = { network: Network; slug: string };
export type RouteCtx = { params: Promise<Record<string, string>> };

const notFound = (chain: string) =>
  NextResponse.json(
    { error: "unknown_chain", message: `No such chain: ${chain}`, paths: ADVERTISED.map((n) => apiPath(n, "/v1/…")) },
    { status: 404 },
  );

/**
 * Paid routes: the URL's chain slug, or the 404 to send. The old `/api/v1/*` paths are a segment
 * shorter so they never reach here — `app/api/v1/[...path]` answers those.
 */
export async function resolveChain(ctx: RouteCtx): Promise<ChainCtx | NextResponse> {
  const { chain } = await ctx.params;
  const network = networkOfSlug(chain);
  if (network && ADVERTISED.includes(network)) return { network, slug: chain };
  return notFound(chain);
}

/**
 * Free follow-up routes: returns the 404 to send, or null to continue. They proxy by id and
 * genuinely do not care which chain, but the slug still has to be a real one — otherwise every
 * resource gains unlimited URL aliases and the run log's `endpoint` column stops meaning anything.
 */
export async function requireChain(ctx: RouteCtx): Promise<NextResponse | null> {
  const { chain } = await ctx.params;
  return networkOfSlug(chain) ? null : notFound(chain);
}

export { CHAINS };

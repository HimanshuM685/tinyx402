/**
 * Pay for any tinyx402 endpoint from a script. NETWORK picks the chain (see lib/chains.ts).
 *   NETWORK=eip155:5042002 PRIVATE_KEY=0x... pnpm pay search "x402 protocol"
 *   PRIVATE_KEY=0x... pnpm pay fetch https://example.com
 *   PRIVATE_KEY=0x... pnpm pay agent https://news.ycombinator.com "top 3 story titles"
 *   PRIVATE_KEY=0x... pnpm pay research "state of x402 adoption"     (then follows free events)
 *   PRIVATE_KEY=0x... pnpm pay datasets "Coffee shops in Oakland with website" 10
 *   PRIVATE_KEY=0x... pnpm pay browser https://www.tinyfish.ai
 *
 * Hedera (payer is a 0.0.x account associated with USDC; PAY_ASSET=hbar pays in HBAR instead):
 *   NETWORK=hedera:testnet HEDERA_ACCOUNT_ID=0.0.x HEDERA_PRIVATE_KEY=... pnpm pay search "x402"
 */
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { privateKeyToAccount } from "viem/accounts";
import { readSse } from "../lib/sse";
import { CHAINS, HEDERA_ID_RE, NETWORKS, apiPath, isNetwork, type Network } from "../lib/chains";
import { toTinybars } from "../lib/pricing";

const BASE = process.env.TINYX402_URL || "http://localhost:3000";

// Which chain to pay on. Every 402 offers them all, so this has to be chosen, not defaulted —
// NETWORK=eip155:1874 pnpm pay search "…"
const chosen = process.env.NETWORK;
if (!isNetwork(chosen)) {
  throw new Error(`Set NETWORK to one of: ${NETWORKS.join(", ")}`);
}
// Declared type, not just narrowed: main() is hoisted, so narrowing would not reach inside it.
const network: Network = chosen;
const cfg = CHAINS[network];
// USD cap in 6-decimal base units; converted for HBAR at the same rate the server prices with.
const cap = process.env.MAX_PER_PAYMENT || "500000";

/**
 * Hedera key: DER, or raw hex for ECDSA (portal default) / ED25519 (HEDERA_KEY_TYPE=ed25519).
 * Told apart by length, not prefix: a raw 32-byte key is 64 hex chars and starts with "30" one
 * time in 256; DER wraps the same key in a header, so it is always longer.
 */
function hederaKey(k: string) {
  k = k.trim().replace(/^0x/, "");
  if (k.length > 64) return PrivateKey.fromStringDer(k);
  return process.env.HEDERA_KEY_TYPE === "ed25519" ? PrivateKey.fromStringED25519(k) : PrivateKey.fromStringECDSA(k);
}

let payer: string;
let paidFetch: typeof fetch;
if (cfg.kind === "hedera") {
  const id = process.env.HEDERA_ACCOUNT_ID ?? "";
  if (!HEDERA_ID_RE.test(id) || !process.env.HEDERA_PRIVATE_KEY) throw new Error("Set HEDERA_ACCOUNT_ID (0.0.x) and HEDERA_PRIVATE_KEY");
  const hbar = process.env.PAY_ASSET === "hbar";
  const signer = createClientHederaSigner(id, hederaKey(process.env.HEDERA_PRIVATE_KEY), { network });
  payer = id;
  // Allowlisting only the chosen asset makes the choice binding: the 402 offers USDC and HBAR.
  paidFetch = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [{ network, client: new ExactHederaScheme(signer) }],
    spendControls: {
      allowedAssets: [
        hbar
          ? { network, asset: cfg.altAssets[0].address, maxAmountPerPayment: toTinybars(cap) }
          : { network, asset: cfg.asset.address, maxAmountPerPayment: cap },
      ],
    },
  });
} else {
  const account = privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`);
  payer = account.address;
  paidFetch = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [{ network, client: new ExactEvmScheme(account) }],
    spendControls: { allowedAssets: [{ network, asset: cfg.asset.address, maxAmountPerPayment: cap }] },
  });
}

const [cmd, a, b] = process.argv.slice(2);
const stream = process.argv.includes("--stream");
const post = (path: string, body: unknown) =>
  paidFetch(`${BASE}${apiPath(network, path)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function main() {
  const res = await ({
    search: () => paidFetch(`${BASE}${apiPath(network, "/v1/search")}?query=${encodeURIComponent(a)}`),
    fetch: () => post("/v1/fetch", { urls: [a] }),
    agent: () => post(stream ? "/v1/agent/run-sse" : "/v1/agent/run", { url: a, goal: b }),
    research: () => post("/v1/research", { query: a, mode: "deep" }),
    datasets: () => post("/v1/datasets", { prompt: a, target_rows: Number(b || 10) }),
    browser: () => post("/v1/browser", a ? { url: a } : {}),
  }[cmd] ?? (() => { throw new Error("usage: pay <search|fetch|agent|research|datasets|browser> ...") }))();

  console.error(`HTTP ${res.status} (payer ${payer})`);
  if (res.headers.get("content-type")?.includes("event-stream") && res.body) {
    for await (const ev of readSse(res.body)) console.log(ev.event, JSON.stringify(ev.data));
  } else {
    const body = await res.json();
    console.log(JSON.stringify(body, null, 2));
    const h = res.headers.get("PAYMENT-RESPONSE");
    if (h) console.error("settlement:", decodePaymentResponseHeader(h));
    // Research / Datasets keep running; follow the free event stream.
    if (res.ok && body.events_url) {
      // Each stream request lives at most 5 min on Vercel; reconnect until `done`.
      let finished = false;
      for (let attempt = 0; attempt < 12 && !finished; attempt++) {
        const ev = await fetch(`${BASE}${body.events_url}`);
        if (!ev.ok || !ev.body) break;
        for await (const e of readSse(ev.body)) {
          const name = (e.data as { event?: string })?.event ?? e.event;
          if (name === "done") finished = true;
          if (name !== "heartbeat") console.log(name, JSON.stringify(e.data).slice(0, 300));
        }
      }
      if (body.rows_url) console.log(JSON.stringify(await (await fetch(`${BASE}${body.rows_url}`)).json(), null, 2));
    }
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});

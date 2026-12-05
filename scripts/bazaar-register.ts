/**
 * List every paid endpoint in each chain's facilitator Bazaar (re-run on each deploy to re-verify).
 *   PAY_TO_ADDRESS=0x... HEDERA_PAY_TO=0.0.x NEXT_PUBLIC_SITE_URL=https://your.app pnpm bazaar:register
 * Each facilitator calls every URL itself; its live 402 must pay that chain's pay-to account.
 * Nothing is trusted from this request: the 402 is the proof, so re-running is always safe.
 */
import { ENDPOINTS } from "../lib/pricing";
import { CHAINS, apiPath, type Network } from "../lib/chains";
import { ADVERTISED, facilitatorUrlFor, payToFor } from "../lib/chain-guard";

const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
if (!site.startsWith("https://")) throw new Error("NEXT_PUBLIC_SITE_URL must be a public https:// URL");

type Result = { url: string; method?: string; status?: string; detail?: string; networks?: string[] };

/**
 * Each chain has its own Bazaar and its own facilitator. Register that chain's own URLs there,
 * so a listing only ever contains endpoints the facilitator reading it can actually settle.
 * The Hedera facilitator keeps separate testnet/mainnet catalogs, so it is told which one.
 */
async function register(network: Network) {
  const c = CHAINS[network];
  const facilitator = facilitatorUrlFor(network); // honours <SLUG>_FACILITATOR_URL, like the server
  const endpoints = ENDPOINTS.map((e) => ({ url: `${site}${apiPath(network, e.path)}`, method: e.method }));
  const body =
    c.kind === "hedera"
      ? { payTo: payToFor(network), network: c.ledger, website: site, endpoints }
      : { payTo: payToFor(network), name: "tinyx402", website: site, endpoints };
  const res = await fetch(`${facilitator}/discovery/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = (await res.json().catch(() => null)) as { listed?: number | boolean; page?: string; endpoints?: Result[] } | null;
  console.log(`\n${c.label} — ${facilitator} (HTTP ${res.status})`);
  if (!out?.endpoints) console.log(JSON.stringify(out, null, 2));
  for (const e of out?.endpoints ?? []) console.log(`  ${String(e.status ?? "?").padEnd(11)} ${(e.method ?? "GET").padEnd(4)} ${e.url}${e.status === "verified" ? "" : `  (${e.detail})`}`);
  if (out?.page) console.log(`  page: ${new URL(out.page, facilitator)}`);
  // Facilitators answer with a count (must cover every endpoint) or just `true`.
  return res.ok && (typeof out?.listed === "number" ? out.listed === endpoints.length : out?.listed === true);
}

async function main() {
  const results = await Promise.all(
    ADVERTISED.map((n) => register(n).catch((e) => (console.error(`${n}:`, e.message), false))),
  );
  if (results.some((ok) => !ok)) {
    console.error("\nNot every endpoint was listed (see above).");
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

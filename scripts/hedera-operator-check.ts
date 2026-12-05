/**
 * Read-only check of the Hedera config before deploying. Spends nothing.
 *   pnpm hedera:check        (reads .env / .env.local)
 *
 * Google wallets get a Hedera account only if an existing, funded testnet account (the operator)
 * pays to create it. This verifies that account against the mirror node, and that HEDERA_PAY_TO
 * can actually receive USDC.
 */
import { CHAINS, NETWORKS, type HederaChainConfig } from "../lib/chains";
import { parseHederaKey } from "../lib/hedera-account";

const net = NETWORKS.find((n) => CHAINS[n].kind === "hedera");
if (!net) throw new Error("no Hedera network in lib/chains.ts");
const c = CHAINS[net] as HederaChainConfig;

let failed = false;
const ok = (msg: string) => console.log(`  ok    ${msg}`);
const bad = (msg: string) => ((failed = true), console.log(`  FAIL  ${msg}`));
const mirror = async (path: string) => {
  const r = await fetch(`${c.mirrorNode}${path}`);
  return r.ok ? r.json() : null;
};

async function main() {
  console.log(`${c.label} (${c.mirrorNode})`);
  const id = process.env.HEDERA_OPERATOR_ID?.trim() ?? "";
  const keyStr = process.env.HEDERA_OPERATOR_KEY?.trim() ?? "";
  if (!/^0\.0\.\d+$/.test(id)) bad(`HEDERA_OPERATOR_ID is ${id ? `"${id}", not a 0.0.x id` : "not set"}`);
  if (!keyStr) bad("HEDERA_OPERATOR_KEY is not set");

  if (!failed) {
    let pub = "";
    try {
      pub = parseHederaKey(keyStr, process.env.HEDERA_OPERATOR_KEY_TYPE).publicKey.toStringRaw().toLowerCase();
      ok("HEDERA_OPERATOR_KEY parses");
    } catch (e) {
      bad(`HEDERA_OPERATOR_KEY does not parse: ${(e as Error).message}`);
    }
    const acct = await mirror(`/api/v1/accounts/${id}`);
    if (!acct) bad(`operator ${id} not found on ${c.label} (create one at portal.hedera.com)`);
    else if (acct.deleted) bad(`operator ${id} is deleted`);
    else {
      ok(`operator ${id} exists`);
      const hbar = Number(acct.balance?.balance ?? 0) / 1e8;
      if (hbar >= 1) ok(`operator balance ${hbar} HBAR`);
      else bad(`operator balance ${hbar} HBAR — fund it (portal.hedera.com faucet); account creation costs HBAR`);
      const onChain = String(acct.key?.key ?? "").toLowerCase();
      if (pub && onChain.endsWith(pub)) ok(`key matches the account's on-chain ${acct.key?._type} key`);
      else if (pub) {
        const onChainEd = acct.key?._type === "ED25519";
        const configuredEd = process.env.HEDERA_OPERATOR_KEY_TYPE === "ed25519";
        const hint = onChainEd === configuredEd || keyStr.startsWith("30")
          ? "this is not the account's key"
          : `the account uses ${acct.key?._type}: ${onChainEd ? "set HEDERA_OPERATOR_KEY_TYPE=ed25519" : "unset HEDERA_OPERATOR_KEY_TYPE (ECDSA)"}`;
        bad(`key does not match the account's on-chain ${acct.key?._type ?? "?"} key — ${hint}`);
      }
    }
  }

  const payTo = process.env.HEDERA_PAY_TO?.trim() ?? "";
  if (!/^0\.0\.\d+$/.test(payTo)) bad(`HEDERA_PAY_TO is ${payTo ? `"${payTo}", not a 0.0.x id` : "not set"} (Hedera routes are not advertised without it)`);
  else {
    const p = await mirror(`/api/v1/accounts/${payTo}`);
    if (!p || p.deleted) bad(`HEDERA_PAY_TO ${payTo} not found on ${c.label}`);
    else {
      ok(`HEDERA_PAY_TO ${payTo} exists`);
      const t = await mirror(`/api/v1/accounts/${payTo}/tokens?token.id=${c.asset.address}`);
      const autoSlots = Number(p.max_automatic_token_associations ?? 0);
      if (t?.tokens?.length) ok(`HEDERA_PAY_TO is associated with ${c.asset.symbol} ${c.asset.address}`);
      else if (autoSlots === -1 || autoSlots > 0) ok(`HEDERA_PAY_TO auto-associates (${autoSlots === -1 ? "unlimited" : autoSlots} slots), so ${c.asset.symbol} can land`);
      else bad(`HEDERA_PAY_TO is not associated with ${c.asset.symbol} ${c.asset.address} — USDC payments would fail /verify (associate it in HashPack: Tokens → +)`);
    }
  }

  console.log(failed ? "\nHedera config has problems (see FAIL lines)." : "\nHedera config ok.");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

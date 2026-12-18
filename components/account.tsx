"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccount, useReadContract } from "wagmi";
import { ConnectButton, useConnectModal } from "@rainbow-me/rainbowkit";
import { authClient } from "@/lib/auth/client";
import { CHAINS, EVM_NETWORKS, NETWORKS, explorerAddress, formatAmount, type EvmNetwork } from "@/lib/chains";
import { hederaBalances } from "@/lib/hedera-wallet";
import { BALANCE_QUERY, BalanceRefresh, hederaBalanceKey, refreshBalances } from "@/lib/balances";
import { erc20Abi } from "@/lib/wagmi";
import { CopyButton } from "./copy-button";

export type PlatformWallet = {
  user: { name: string; email: string; image?: string | null };
  address: `0x${string}`;
  /** Hedera account owned by the same key; null when this deployment has no Hedera operator. */
  hedera: { accountId: string; usdcAssociated: boolean } | null;
  /** Why the Hedera account is missing, when it should be there (e.g. schema not migrated). */
  hederaError?: string;
  maxPerPayment: string;
};
type WalletState = { wallet: PlatformWallet | null; authEnabled: boolean; error?: string };

const KEY = ["platform-wallet"];
const SIGNED_OUT: WalletState = { wallet: null, authEnabled: true };
const VERIFIER = "neon_auth_session_verifier";

/**
 * Google returns to `?neon_auth_session_verifier=…`. `proxy.ts` tries to swap it for the session
 * cookie on the navigation, but if that didn't happen the verifier is still in the URL, and the
 * SDK's own client path finishes it: `getSession()` forwards the verifier to /api/auth, which sets
 * the cookie, then strips it from the URL. Without this the user lands back signed out.
 */
async function finishOAuthReturn() {
  if (!new URLSearchParams(window.location.search).has(VERIFIER)) return;
  try {
    await authClient.getSession();
  } finally {
    const url = new URL(window.location.href); // the SDK strips it only on success
    if (url.searchParams.has(VERIFIER)) {
      url.searchParams.delete(VERIFIER);
      history.replaceState(history.state, "", url.href);
    }
  }
}

/**
 * Google-login platform wallet. The first fetch after sign-in creates the wallet server-side
 * (saved in the `wallets` table), so returning from Google is all it takes.
 *
 * Only 401 means signed out. Anything else that failed has to surface as `error`: a signed-in
 * user whose wallet errored used to render as "Get started", which looks exactly like the
 * sign-in silently doing nothing.
 */
export function usePlatformWallet() {
  const q = useQuery({
    queryKey: KEY,
    queryFn: async (): Promise<WalletState> => {
      await finishOAuthReturn().catch(() => {}); // a failed exchange surfaces below as signed out
      const r = await fetch("/api/wallet");
      if (r.ok) return { wallet: await r.json(), authEnabled: true };
      if (r.status === 401) return SIGNED_OUT;
      if (r.status === 503) return { wallet: null, authEnabled: false }; // Google login not configured
      // Thrown, not returned: react-query then keeps the last good wallet through a transient
      // failure on a background refetch, instead of replacing it with an error.
      const { message } = await r.json().catch(() => ({ message: "" }));
      throw new Error(message || `Wallet unavailable (HTTP ${r.status})`);
    },
    // Sign-in reloads the page; sign-out writes the cache. Refetching on focus is for the other
    // tabs: a sign-out there has to drop this tab's chip too.
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  // An error only shows while there is no wallet to show; a failed refetch keeps the good one.
  return { ...q, data: q.data?.wallet ?? null, authEnabled: q.data?.authEnabled ?? q.isError, error: q.data?.wallet ? undefined : q.error?.message };
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Header entry point: "Get started" → chooser; then a Google account chip or the wallet button. */
export function AccountButton() {
  const { data: platform, isLoading, error } = usePlatformWallet();
  const { isConnected } = useAccount();
  if (isLoading) return <span className="h-9 w-28 animate-pulse rounded-lg bg-surface-2" aria-hidden />;
  if (platform) return <AccountChip w={platform} />;
  // Signed in but the wallet failed. Say so — offering "Get started" here reads as a broken login.
  if (error) return <span role="alert" title={error} className="max-w-[16rem] truncate rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{error}</span>;
  if (isConnected) return <ConnectButton chainStatus="icon" showBalance={false} accountStatus={{ smallScreen: "avatar", largeScreen: "address" }} />;
  return <GetStarted />;
}

export function GetStarted({ label = "Get started", className }: { label?: string; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { authEnabled } = usePlatformWallet();
  const { openConnectModal } = useConnectModal();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function google() {
    setPending(true);
    setError("");
    try {
      // The SDK's fetch throws on non-2xx, so `{ error }` is a fallback, not the main path.
      const back = new URL(window.location.href);
      back.searchParams.delete(VERIFIER); // a stale, spent verifier would be read before the new one
      const { error } = await authClient.signIn.social({ provider: "google", callbackURL: back.href });
      if (!error) return; // navigating away to Google; keep the button disabled
      setError(error.message || "Google sign-in failed");
    } catch (e) {
      setError((e as Error).message || "Google sign-in failed");
    }
    setPending(false);
  }

  return (
    <>
      <button
        onClick={() => {
          ref.current?.showModal();
          ref.current?.querySelector<HTMLButtonElement>("[data-primary], [data-wallet]")?.focus(); // not the close button
        }}
        className={className ?? "rounded-lg bg-accent px-3.5 py-2 text-sm font-medium text-accent-ink hover:opacity-90"}
      >
        {label}
      </button>
      <dialog
        ref={ref}
        onClick={(e) => e.target === ref.current && ref.current.close()} // backdrop click
        className="m-auto w-[calc(100%-32px)] max-w-sm rounded-2xl border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-black/50 backdrop:backdrop-blur-sm"
      >
        <div className="p-6">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold">Get started</h2>
              <p className="mt-1 text-sm text-muted">Pay for web APIs per request, in test stablecoins.</p>
            </div>
            <button onClick={() => ref.current?.close()} aria-label="Close" className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-ink">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>

          <div className="flex flex-col gap-2">
            {authEnabled && (
              <button
                data-primary
                onClick={google}
                disabled={pending}
                className="flex items-center justify-center gap-3 rounded-xl border border-line bg-bg px-4 py-3 text-sm font-medium hover:bg-surface-2 disabled:opacity-60"
              >
                <GoogleIcon />
                {pending ? "Redirecting to Google…" : "Continue with Google"}
              </button>
            )}
            <button
              data-wallet
              onClick={() => {
                ref.current?.close();
                openConnectModal?.();
              }}
              className="flex items-center justify-center gap-3 rounded-xl border border-line bg-bg px-4 py-3 text-sm font-medium hover:bg-surface-2"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18M16 14.5h2" /></svg>
              Connect a wallet
            </button>
          </div>

          {error && <p role="alert" className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{error}</p>}

          <ul className="mt-5 space-y-1.5 border-t border-line pt-4 text-xs text-muted">
            {authEnabled && <li><span className="text-ink">Google</span> creates one wallet: an address for Arc and Whitechain, plus a Hedera account. No extension, no pop-ups when you pay.</li>}
            <li><span className="text-ink">Wallet</span>: MetaMask, Rabby, Brave, Coinbase or any browser wallet. Hedera uses HashPack, connected in the playground.</li>
            <li>
              Agents and scripts need neither. Call the API with x402 directly. <Link href="/docs/authentication" className="text-accent hover:underline" onClick={() => ref.current?.close()}>How</Link>
            </li>
          </ul>
        </div>
      </dialog>
    </>
  );
}

/** One chain's balance for the platform wallet. Its own component so the hook isn't in a loop. */
function Balance({ address, network }: { address: `0x${string}`; network: EvmNetwork }) {
  const { asset, chain } = CHAINS[network];
  const bal = useReadContract({
    // balanceOf, i.e. the ERC-20 view. On Arc the native view is 18 decimals for the same
    // money — reading that here would overstate the balance by a factor of 10^12.
    address: asset.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address],
    chainId: chain.id,
    query: BALANCE_QUERY,
  });
  return (
    <p className="mt-1 flex items-baseline justify-between gap-2 font-mono text-xs">
      <span className="text-muted">{CHAINS[network].label}</span>
      <span>
        {bal.data === undefined ? "–" : formatAmount(bal.data as bigint, network)} {asset.symbol}
      </span>
    </p>
  );
}

const HEDERA_NET = NETWORKS.find((n) => CHAINS[n].kind === "hedera");

/** The Hedera side of the platform wallet: id, balances, and where to send USDC. */
function HederaAccount({ accountId, usdcAssociated, error }: { accountId: string; usdcAssociated: boolean; error?: string }) {
  const bal = useQuery({ queryKey: hederaBalanceKey(accountId), queryFn: () => hederaBalances(accountId), ...BALANCE_QUERY });
  if (!HEDERA_NET) return null;
  const c = CHAINS[HEDERA_NET];
  // Auto-associating account: no USDC row yet means nothing received yet, i.e. 0.
  const usdc = bal.data ? (bal.data.usdc ?? BigInt(0)) : undefined;
  return (
    <div className="mt-2 border-t border-line pt-2">
      <p className="flex items-center justify-between gap-2 text-xs text-muted">
        {c.label} account
        <span className="flex items-center gap-1.5 font-mono text-ink">
          <a href={explorerAddress(accountId, HEDERA_NET)} target="_blank" rel="noreferrer" className="hover:underline">{accountId}</a>
          <CopyButton text={accountId} />
        </span>
      </p>
      <p className="mt-1 flex items-baseline justify-between gap-2 font-mono text-xs">
        <span className="text-muted">{c.asset.symbol}</span>
        <span>{usdc === undefined ? "–" : formatAmount(usdc, HEDERA_NET)}</span>
      </p>
      <p className="mt-1 flex items-baseline justify-between gap-2 font-mono text-xs">
        <span className="text-muted">HBAR</span>
        <span>{bal.data?.hbar === undefined ? "–" : formatAmount(bal.data.hbar, HEDERA_NET, 8)}</span>
      </p>
      {!usdcAssociated && (
        <p className="mt-2 rounded-md bg-warn/10 px-2 py-1.5 text-xs text-warn">
          {error ? `Can't receive USDC yet: ${error}` : "Preparing your Hedera account for USDC…"}
        </p>
      )}
      {usdcAssociated && usdc === BigInt(0) && (
        <p className="mt-2 rounded-md bg-accent-soft/60 px-2 py-1.5 text-xs">
          Ready for USDC.{" "}
          <a href="https://faucet.circle.com" target="_blank" rel="noreferrer" className="text-accent underline">faucet.circle.com</a> → Network:{" "}
          <strong>Hedera Testnet</strong> → address <span className="font-mono">{accountId}</span> → Send. It shows here within ~15 s. No HBAR needed.
        </p>
      )}
    </div>
  );
}

function AccountChip({ w }: { w: PlatformWallet }) {
  const qc = useQueryClient();
  const [signOutError, setSignOutError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  return (
    <details className="relative" onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && refreshBalances(qc)}>
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg border border-line px-2 py-1.5 text-sm hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
        <Avatar w={w} />
        <span className="hidden font-mono text-xs sm:inline">{short(w.address)}</span>
      </summary>
      <div className="absolute right-0 z-50 mt-2 w-72 rounded-xl border border-line bg-surface p-4 text-sm shadow-xl">
        <p className="truncate font-medium">{w.user.name}</p>
        <p className="truncate text-xs text-muted">{w.user.email}</p>
        <div className="mt-3 rounded-lg bg-surface-2 p-3">
          <p className="flex items-start justify-between gap-2 text-xs text-muted">
            <span>Your wallet · one key: this address on EVM chains, plus a Hedera account</span>
            <BalanceRefresh className="shrink-0" />
          </p>
          <p className="mt-1 flex items-center justify-between gap-2 font-mono text-xs">
            {short(w.address)} <CopyButton text={w.address} />
          </p>
          <div className="mt-2 border-t border-line pt-2">
            {EVM_NETWORKS.map((n) => (
              <Balance key={n} address={w.address} network={n} />
            ))}
          </div>
          {w.hedera && <HederaAccount accountId={w.hedera.accountId} usdcAssociated={w.hedera.usdcAssociated} error={w.hederaError} />}
          {!w.hedera && w.hederaError && (
            <p className="mt-2 border-t border-line pt-2 text-xs text-warn">Hedera account unavailable: {w.hederaError}</p>
          )}
        </div>
        <Link href="/docs/networks#getting-test-funds" className="mt-3 block text-xs text-accent hover:underline">
          Get test funds
        </Link>
        <button
          disabled={signingOut}
          onClick={async () => {
            setSignOutError("");
            setSigningOut(true);
            try {
              // The SDK's fetch throws on non-2xx; `{ error }` is only a fallback. Clear the
              // cache only after the server confirmed, or the chip vanishes while the session
              // cookie lives on and the next reload signs you back in.
              const { error } = await authClient.signOut();
              if (error) throw new Error(error.message || "Sign out failed");
              qc.setQueryData(KEY, SIGNED_OUT); // signed-out UI now, not after a refetch
              qc.invalidateQueries({ queryKey: KEY }); // then confirm with /api/wallet
            } catch (e) {
              setSignOutError((e as Error).message || "Sign out failed");
            } finally {
              setSigningOut(false);
            }
          }}
          className="mt-3 w-full rounded-lg border border-line px-3 py-2 text-sm hover:bg-surface-2 disabled:opacity-60"
        >
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
        {signOutError && <p role="alert" className="mt-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{signOutError}</p>}
      </div>
    </details>
  );
}

function Avatar({ w }: { w: PlatformWallet }) {
  // eslint-disable-next-line @next/next/no-img-element -- remote Google avatar, tiny, no optimizer config needed
  if (w.user.image) return <img src={w.user.image} alt="" className="size-6 rounded-full" referrerPolicy="no-referrer" />;
  return <span className="grid size-6 place-items-center rounded-full bg-accent text-xs font-semibold text-accent-ink">{(w.user.name || w.user.email)[0]?.toUpperCase()}</span>;
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

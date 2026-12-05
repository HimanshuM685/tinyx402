"use client";
import { useSyncExternalStore } from "react";
import { useIsFetching, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";

/**
 * Every balance read (wagmi ERC-20/native, Hedera mirror node) uses this, so a deposit made while
 * the page is open shows up on its own. React Query pauses refetchInterval in background tabs.
 */
export const BALANCE_QUERY = { refetchInterval: 15_000, refetchOnWindowFocus: true, staleTime: 5_000 } as const;

/** Wagmi keys start with "readContract" / "balance"; the Hedera query uses ["balance", "hedera", id]. */
const isBalance = (q: Query) => ["readContract", "balance"].includes(String(q.queryKey[0]));

export const hederaBalanceKey = (accountId: string | undefined) => ["balance", "hedera", accountId] as const;

/** Refetch every balance on the page now (after a payment, on Refresh, when the menu opens). */
export const refreshBalances = (qc: QueryClient) => qc.invalidateQueries({ predicate: isBalance });

// A 5-second clock as an external store: re-renders the "ago" label without impure render code.
const tick = (cb: () => void) => {
  const t = setInterval(cb, 5_000);
  return () => clearInterval(t);
};
const clock = () => Math.floor(Date.now() / 5_000) * 5_000;

/** "just now" / "12s ago" for the newest balance read. */
function useAgo(at: number) {
  const now = useSyncExternalStore(tick, clock, () => 0);
  if (!at || !now) return "";
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 5 ? "just now" : s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
}

/** ↻ button + "updated Xs ago" for every balance on the page. */
export function BalanceRefresh({ className = "" }: { className?: string }) {
  const qc = useQueryClient();
  const fetching = useIsFetching({ predicate: isBalance }) > 0;
  const newest = Math.max(
    0,
    ...qc.getQueryCache().findAll({ predicate: isBalance }).map((q) => q.state.dataUpdatedAt),
  );
  const ago = useAgo(newest);
  return (
    <span className={`flex items-center gap-1.5 text-[11px] text-muted ${className}`}>
      {ago && <span>updated {ago}</span>}
      <button
        type="button"
        onClick={() => refreshBalances(qc)}
        disabled={fetching}
        aria-label="Refresh balances"
        title="Refresh balances"
        className="rounded px-1 hover:text-ink disabled:opacity-50"
      >
        <span aria-hidden className={fetching ? "inline-block animate-spin" : ""}>↻</span>
      </button>
    </span>
  );
}

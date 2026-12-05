"use client";
import { createContext, useContext } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { NETWORKS, isNetwork, type Network } from "./chains";

const KEY = ["network"];

/**
 * The chains this deployment actually sells on (lib/chain-guard ADVERTISED, server-only), handed
 * down from the root layout. The picker offers only these, so nobody can pick a chain whose
 * routes answer 404.
 */
const Advertised = createContext<Network[]>(NETWORKS);
export const AdvertisedNetworks = Advertised.Provider;
const STORE = "tinyx402.network";

/**
 * The chain the user chose to pay on. Starts `null` on purpose — there is no default, so the
 * UI has to ask before it can send a paid request. Shared through react-query the same way
 * usePlatformWallet shares wallet state, so the header picker and the playground stay in sync.
 */
export function useNetwork() {
  const qc = useQueryClient();
  const networks = useContext(Advertised);
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: (): Network | null => {
      try {
        const v = localStorage.getItem(STORE);
        return isNetwork(v) ? v : null;
      } catch {
        return null; // private window / blocked site data
      }
    },
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  return {
    // A stored pick the deployment no longer advertises counts as no pick.
    network: data && networks.includes(data) ? data : null,
    networks,
    setNetwork: (n: Network) => {
      try {
        localStorage.setItem(STORE, n);
      } catch {}
      qc.setQueryData(KEY, n);
    },
  };
}

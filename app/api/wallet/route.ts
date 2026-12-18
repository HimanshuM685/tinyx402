import { NextResponse } from "next/server";
import { auth, currentUser } from "@/lib/auth/server";
import { errorText, getOrCreateWallet, walletErrorHint, MAX_PLATFORM_PAYMENT } from "@/lib/wallet";
import { ensureHederaAccount, hederaDisabledReason } from "@/lib/hedera-account";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Signed-in user's platform wallet (created on first call). Web app only; the x402 API needs no login. */
export async function GET() {
  if (!auth) return NextResponse.json({ user: null, auth: false }, { status: 503 }); // Google login not configured
  const user = await currentUser();
  if (!user) return NextResponse.json({ user: null }, { status: 401 });
  try {
    const address = await getOrCreateWallet(user.id);
    // Same key, Hedera account: created on-chain on first visit (also for existing users). A
    // failure here must not take the EVM wallet down with it — Hedera just shows as unavailable.
    let hedera: { accountId: string; usdcAssociated: boolean } | null = null;
    let hederaError: string | undefined;
    try {
      const state = await ensureHederaAccount(user.id);
      hedera = state ? { accountId: state.accountId, usdcAssociated: state.usdcAssociated } : null;
      // null without an error means "switched off": say so instead of silently omitting Hedera.
      hederaError = state ? state.error : (hederaDisabledReason() ?? undefined);
    } catch (e) {
      // Never let Hedera take the EVM wallet down: report it next to the wallet instead.
      const msg = errorText(e);
      console.error("hedera account unavailable:", msg);
      const operatorFailure = msg.match(/operator \S+ could not create the Hedera account: [^|]+/);
      hederaError = operatorFailure
        ? operatorFailure[0].trim()
        : walletErrorHint(msg).replace(/^Signed in, but /, "").replace(/^your wallet/, "your Hedera account");
    }
    return NextResponse.json({
      user: { name: user.name, email: user.email, image: user.image },
      address,
      hedera,
      hederaError,
      maxPerPayment: String(MAX_PLATFORM_PAYMENT),
    });
  } catch (e) {
    // Distinct from 401 on purpose: the UI must not redraw a working session as "signed out".
    const msg = errorText(e);
    console.error("wallet unavailable:", msg);
    return NextResponse.json({ error: "wallet_unavailable", message: walletErrorHint(msg) }, { status: 500 });
  }
}

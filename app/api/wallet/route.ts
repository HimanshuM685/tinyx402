import { NextResponse } from "next/server";
import { auth, currentUser } from "@/lib/auth/server";
import { getOrCreateWallet, walletErrorHint, MAX_PLATFORM_PAYMENT } from "@/lib/wallet";
import { ensureHederaAccount } from "@/lib/hedera-account";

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
    let hedera: { accountId: string } | null = null;
    try {
      const accountId = await ensureHederaAccount(user.id);
      hedera = accountId ? { accountId } : null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("hedera account unavailable:", msg);
      if (/hedera_account_id/i.test(msg)) throw e; // schema not migrated: report it as such
    }
    return NextResponse.json({
      user: { name: user.name, email: user.email, image: user.image },
      address,
      hedera,
      maxPerPayment: String(MAX_PLATFORM_PAYMENT),
    });
  } catch (e) {
    // Distinct from 401 on purpose: the UI must not redraw a working session as "signed out".
    const msg = e instanceof Error ? e.message : String(e);
    console.error("wallet unavailable:", msg);
    return NextResponse.json({ error: "wallet_unavailable", message: walletErrorHint(msg) }, { status: 500 });
  }
}

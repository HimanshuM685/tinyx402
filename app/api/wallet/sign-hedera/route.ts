import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/server";
import { signHederaPayment, type HederaAuthRequest } from "@/lib/hedera-account";
import { rateLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * Signs an x402 Hedera payment from the user's platform wallet. The client names the terms; the
 * server builds the TransferTransaction itself. Policy lives in checkHederaAuthorization().
 */
export async function POST(req: NextRequest) {
  const limited = rateLimit(req);
  if (limited) return limited;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as HederaAuthRequest | null;
  if (!body) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  try {
    const out = await signHederaPayment(user.id, body);
    return NextResponse.json(out, { status: "error" in out ? 400 : 200 });
  } catch (e) {
    console.error("sign-hedera:", e);
    return NextResponse.json({ error: "Hedera signing unavailable" }, { status: 502 });
  }
}

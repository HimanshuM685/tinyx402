import "server-only";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import type { Product } from "./pricing";

/**
 * Apify pay-per-event billing. On Apify the caller is already an authenticated Apify user, so the
 * x402 paywall is switched off and each successful call is charged as an Apify event instead.
 *
 * Events must match the ones defined in the Actor's monetization settings (Apify Console):
 *   agent-run  $0.40  per completed agent run (primary), max_steps capped at APIFY_AGENT_MAX_STEPS
 *   fetch-url  $0.003 per URL that came back
 *   search     $0.008 per search
 * Research, Datasets and Browser are not sold on Apify: their TinyFish cost is above, or not
 * bounded by, anything a flat event price covers.
 *
 * Read lazily (functions, not constants) so selftest can toggle the environment.
 */
export const onApify = () => process.env.APIFY_IS_AT_HOME === "1";

/** Set by Apify for single-tenant runs. Free-plan users earn the developer nothing. */
export const payingUser = () => process.env.APIFY_USER_IS_PAYING === "1";

/** TinyFish bills $0.016 per agent step and reports no step count, so the run price assumes this cap. */
export const APIFY_AGENT_MAX_STEPS = 20;

export const APIFY_EVENTS: Partial<Record<Product, string>> = {
  agent: "agent-run",
  fetch: "fetch-url",
  search: "search",
};

/** Products a free-plan user may call: the ones whose TinyFish cost per call is a fraction of a cent. */
const FREE_PLAN_PRODUCTS: Product[] = ["search", "fetch"];

/** Why this product can't be sold to this caller on Apify, or null when it can. */
export function apifyRefusal(product: Product, paying = payingUser()): { status: number; error: string; message: string } | null {
  if (!APIFY_EVENTS[product])
    return { status: 404, error: "not_available_on_apify", message: `${product} is not offered on Apify. Use search, fetch or agent.` };
  if (!paying && !FREE_PLAN_PRODUCTS.includes(product))
    return { status: 403, error: "paid_plan_required", message: `${product} needs a paid Apify plan.` };
  return null;
}

/** How many events a successful response is worth. Fetch charges per URL that succeeded. */
export function apifyCount(product: Product, output: unknown): number {
  if (product === "fetch") {
    const n = (output as { results?: unknown[] } | null)?.results?.length ?? 0;
    return Math.max(n, 1);
  }
  return 1;
}

/**
 * Charge one custom event through Apify's run API. Called directly rather than via the SDK's
 * Actor.charge(), because the SDK can't pass the per-request id that multi-tenant Server Actors
 * need. Single-tenant runs ignore requestId, so this works in both modes.
 * Must run before the response is sent: the request id expires with the request.
 */
export async function apifyCharge(req: NextRequest, eventName: string, count = 1) {
  const runId = process.env.ACTOR_RUN_ID;
  const token = process.env.APIFY_TOKEN;
  if (!runId || !token) throw new Error("ACTOR_RUN_ID / APIFY_TOKEN not set");
  const requestId = req.headers.get("x-actor-request-id") ?? undefined;
  const base = process.env.APIFY_API_BASE_URL || "https://api.apify.com";
  const res = await fetch(`${base}/v2/actor-runs/${runId}/charge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      // One charge per request and event; a retry with the same key is not counted twice.
      "idempotency-key": `${requestId ?? randomUUID()}:${eventName}`,
    },
    body: JSON.stringify({ eventName, count, ...(requestId && { requestId }) }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Apify charge ${eventName} failed: HTTP ${res.status} ${await res.text().catch(() => "")}`);
}

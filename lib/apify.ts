import "server-only";
import { randomUUID } from "node:crypto";
import { DATASET_DEFAULT_ROWS, DATASET_MAX_ROWS, type Product } from "./pricing";

/** Minimal request shape (NextRequest, Request, or a test double). */
type ChargeRequest = { headers: { get(name: string): string | null } };

/**
 * Apify Standby (Server Actor) pay-per-event billing.
 *
 * When `APIFY_IS_AT_HOME=1`, callers are already authenticated Apify users, so the x402 paywall is
 * skipped and each successful call is charged as a custom PPE event instead. Non-Apify deploys
 * (Vercel, local) never set that env and keep normal x402 behavior.
 *
 * Event names must match Apify Console → Publishing → Monetization. Charge via the run charge API
 * (not the full `apify` SDK) so multi-tenant Standby can pass `requestId` from `X-Actor-Request-ID`.
 *
 * Read lazily (functions, not module constants) so selftest can toggle the environment.
 */

/** True only inside an Apify Actor container. */
export const onApify = () => process.env.APIFY_IS_AT_HOME === "1";

/**
 * Research costs the operator $2 (deep) / $3 (max) on TinyFish after free daily runs — above any
 * sensible default PPE price. Off on Apify unless the operator opts in and configures Console events.
 */
export const apifyResearchEnabled = () => process.env.APIFY_ENABLE_RESEARCH === "1";

/** TinyFish bills per agent step and reports no step count, so a flat agent-run price assumes this cap. */
export const APIFY_AGENT_MAX_STEPS = 20;

/** Pay-per-event keys charged on successful responses (status < 400 / COMPLETED agent runs). */
export const APIFY_EVENTS = {
  search: "web-search",
  fetch: "web-fetch",
  browser: "browser-session",
  agent: "agent-run",
  datasets: "dataset-row",
  research: "research",
  "research-max": "research-max",
} as const;

export type ApifyEventName = (typeof APIFY_EVENTS)[keyof typeof APIFY_EVENTS];

/** Map a product (+ optional body) to the Console event name, or null if not sellable on Apify. */
export function apifyEventFor(product: Product, body?: unknown): ApifyEventName | null {
  if (product === "research") {
    if (!apifyResearchEnabled()) return null;
    const mode = (body as { mode?: string } | null)?.mode;
    return mode === "max" ? APIFY_EVENTS["research-max"] : APIFY_EVENTS.research;
  }
  return APIFY_EVENTS[product] ?? null;
}

/** Why this product can't be sold to this caller on Apify, or null when it can. */
export function apifyRefusal(
  product: Product,
  body?: unknown,
): { status: number; error: string; message: string } | null {
  if (product === "research" && !apifyResearchEnabled()) {
    return {
      status: 404,
      error: "not_available_on_apify",
      message:
        "Research is disabled on Apify Standby (TinyFish costs $2–$3/run). Set APIFY_ENABLE_RESEARCH=1 and configure research / research-max events in Console to enable.",
    };
  }
  if (!apifyEventFor(product, body)) {
    return { status: 404, error: "not_available_on_apify", message: `${product} is not offered on Apify.` };
  }
  return null;
}

/**
 * How many events a successful call is worth. Datasets charge once per `target_rows` (same unit
 * x402 prices); everything else is one event per request.
 */
export function apifyCount(product: Product, input?: unknown): number {
  if (product === "datasets") {
    const raw = (input as { target_rows?: number } | null)?.target_rows ?? DATASET_DEFAULT_ROWS;
    return Math.min(Math.max(Math.trunc(Number(raw)) || 1, 1), DATASET_MAX_ROWS);
  }
  return 1;
}

/** Products whose every call costs the operator TinyFish credit; search and fetch have a free tier. */
const PAID_PLAN_ONLY: Product[] = ["agent", "browser", "datasets", "research"];

type ApifyRun = {
  options?: { maxTotalChargeUsd?: number | null };
  chargedEventCounts?: Record<string, number>;
  /** Null when the run was started through the input interface instead of a server request. */
  standby?: { deployment: string } | null;
  pricingInfo?: {
    pricingPerEvent?: {
      actorChargeEvents?: Record<
        string,
        { eventPriceUsd?: number; eventTieredPricingUsd?: Record<string, { tieredEventPriceUsd: number }> }
      >;
    };
  };
};

type Billing = {
  /** Shared run in the operator's account: Apify prices and limits each caller by request id. */
  multiTenant: boolean;
  paying: boolean;
  priceOf(event: string): number | undefined;
  limitUsd: number;
  /** Charged so far plus reservations for calls in flight. */
  committedUsd: number;
};

const EPSILON = 1e-9; // float dust when summing prices
const apiBase = () => process.env.APIFY_API_BASE_URL || "https://api.apify.com";

function runCredentials() {
  const runId = process.env.ACTOR_RUN_ID;
  const token = process.env.APIFY_TOKEN;
  if (!runId || !token) throw new Error("ACTOR_RUN_ID / APIFY_TOKEN not set");
  return { runId, token };
}

async function loadBilling(runId: string, token: string): Promise<Billing> {
  const res = await fetch(`${apiBase()}/v2/actor-runs/${runId}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Apify run lookup failed: HTTP ${res.status}`);
  const run = ((await res.json()) as { data: ApifyRun }).data;
  const deployment = run.standby?.deployment ?? "";
  const multiTenant = deployment.startsWith("MULTI_TENANT");
  const events = run.pricingInfo?.pricingPerEvent?.actorChargeEvents ?? {};
  const priceOf = (event: string) => {
    const e = Object.hasOwn(events, event) ? events[event] : undefined;
    // The caller's tier is unknown here, so assume the dearest one: never lets a call exceed the limit.
    const tiers = Object.values(e?.eventTieredPricingUsd ?? {}).map((t) => t.tieredEventPriceUsd);
    return e?.eventPriceUsd ?? (tiers.length ? Math.max(...tiers) : undefined);
  };
  const envLimit = process.env.ACTOR_MAX_TOTAL_CHARGE_USD;
  return {
    multiTenant,
    // APIFY_USER_IS_PAYING describes whoever owns the run, which on a shared run is the operator.
    paying: multiTenant ? deployment !== "MULTI_TENANT_FREE_USERS" : process.env.APIFY_USER_IS_PAYING === "1",
    priceOf,
    limitUsd: run.options?.maxTotalChargeUsd ?? (envLimit ? Number(envLimit) : Infinity),
    committedUsd: Object.entries(run.chargedEventCounts ?? {}).reduce((sum, [e, n]) => sum + n * (priceOf(e) ?? 0), 0),
  };
}

// Loaded once per container, then tracked here. A restarted container reloads Apify's own counts.
let cached: { runId: string; billing: Promise<Billing> } | null = null;
function billingFor(runId: string, token: string) {
  if (cached?.runId !== runId) {
    const entry = { runId, billing: loadBilling(runId, token) };
    entry.billing.catch(() => {
      if (cached === entry) cached = null; // retry on the next request
    });
    cached = entry;
  }
  return cached!.billing;
}

type Refusal = { status: number; error: string; message: string };
type Admission = { refused: Refusal } | { refused: null; eventName: ApifyEventName; charge(): Promise<void>; release(): void };

/**
 * Decide whether a call can be paid for BEFORE it costs anything on TinyFish, and hold its price.
 * The charge API can't be relied on for this: it answers 201 even above the user's spending limit,
 * and those charges are never paid out.
 *
 * Then call `charge()` once the work succeeded, or `release()` if it failed.
 */
export async function apifyAdmit(req: ChargeRequest, product: Product, body?: unknown): Promise<Admission> {
  const refused = apifyRefusal(product, body);
  if (refused) return { refused };
  const eventName = apifyEventFor(product, body)!;
  const count = apifyCount(product, body);

  let billing: Billing;
  try {
    const { runId, token } = runCredentials();
    billing = await billingFor(runId, token);
  } catch (e) {
    console.error(e);
    return { refused: { status: 503, error: "billing_unavailable", message: "Apify billing is unavailable, try later" } };
  }

  if (!billing.paying && PAID_PLAN_ONLY.includes(product)) {
    return { refused: { status: 403, error: "paid_plan_required", message: `${product} needs a paid Apify plan. Search and fetch work on the free plan.` } };
  }

  if (billing.multiTenant) {
    const requestId = req.headers.get("x-actor-request-id");
    if (!requestId) return { refused: { status: 400, error: "missing_request_id", message: "Call the Actor through its server URL" } };
    return { refused: null, eventName, charge: () => apifyCharge(eventName, count, requestId), release: () => {} };
  }

  const price = billing.priceOf(eventName);
  if (price === undefined) {
    console.error(`Apify event ${eventName} has no price: add it in Console → Publishing → Monetization`);
    return { refused: { status: 503, error: "billing_unavailable", message: `${product} is not priced on Apify` } };
  }
  const cost = price * count;
  // No await between this check and the reservation, so parallel requests can't share one budget.
  if (billing.committedUsd + cost > billing.limitUsd + EPSILON) {
    return {
      refused: {
        status: 402,
        error: "spending_limit_reached",
        message: `This call costs $${Number(cost.toFixed(6))}, more than is left of this run's $${billing.limitUsd} maximum charge. Raise the limit and start a new run.`,
      },
    };
  }
  billing.committedUsd += cost;
  return {
    refused: null,
    eventName,
    // A failed charge keeps its reservation: Apify may have counted it before the error.
    charge: () => apifyCharge(eventName, count),
    release: () => {
      billing.committedUsd -= cost;
    },
  };
}

/**
 * Charge one custom event through Apify's run API. Prefer this over Actor.charge() so multi-tenant
 * Standby can attach `requestId`. Must run before the response finishes — the request id expires then.
 *
 * The idempotency key must never come from the request: Apify drops a repeated key but still reports
 * success, so a caller reusing one X-Actor-Request-ID on the container URL would pay only once.
 * Each call is one attempt; if retries are added, reuse the key within that one charge.
 */
export async function apifyCharge(eventName: string, count = 1, requestId?: string) {
  const { runId, token } = runCredentials();
  const res = await fetch(`${apiBase()}/v2/actor-runs/${runId}/charge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify({ eventName, count, ...(requestId && { requestId }) }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Apify charge ${eventName}×${count} failed: HTTP ${res.status} ${await res.text().catch(() => "")}`);
  }
}

/** Platform readiness probe: answer early, never charge, never hit x402. */
export function isApifyReadinessProbe(req: ChargeRequest) {
  return Boolean(req.headers.get("x-apify-container-server-readiness-probe"));
}

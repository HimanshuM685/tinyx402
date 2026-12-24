// Minimal asserts on the money path + parsers. Run: pnpm selftest
import assert from "node:assert/strict";

process.env.PAY_TO_ADDRESS ||= "0x000000000000000000000000000000000000dEaD";
process.env.HEDERA_PAY_TO ||= "0.0.12345";

async function main() {
  const { paid } = await import("../lib/x402");
  const { PRICES } = await import("../lib/pricing");
  const { encodeSse, readSse } = await import("../lib/sse");
  const { quote } = await import("../lib/pricing");
  const { agentPayload, relayAgent } = await import("../lib/agent");
  const { DatasetBody, AgentBody, ResearchBody } = await import("../lib/schemas");

  // Prices: exact base units from the spec.
  assert.deepEqual(PRICES, { search: "10000", fetch: "15000", agent: "50000", research: "200000", browser: "30000", datasets: "20000" });

  // Route config: the chain comes from the URL, so each route quotes ONLY its own chain — one
  // asset on EVM, USDC then HBAR on Hedera. Quoting a chain the caller did not ask for is the bug
  // this guards.
  const { CHAINS, NETWORKS, EVM_NETWORKS, MIN_PAYMENT, apiPath, networkOfSlug, explorerTx, explorerAddress, assetsOf } = await import("../lib/chains");
  const { ADVERTISED, payToFor } = await import("../lib/chain-guard");
  const { toTinybars, HBAR_MIN_TINYBARS } = await import("../lib/pricing");
  assert.deepEqual(ADVERTISED, NETWORKS, "every chain with a pay-to must be advertised");
  type Price = { asset: string; amount: string; extra?: unknown };
  const ctx = (body?: unknown) => ({ adapter: { getBody: async () => body } }) as never;
  const prices = async (product: Parameters<typeof paid>[0], n: (typeof NETWORKS)[number], body?: unknown) => {
    const cfg = paid(product, "t", n);
    const opts = Array.isArray(cfg.accepts) ? cfg.accepts : [cfg.accepts];
    for (const o of opts) {
      assert.equal(o.network, n);
      assert.equal(o.scheme, "exact");
      assert.equal(o.payTo, payToFor(n));
    }
    return Promise.all(opts.map(async (o) => (typeof o.price === "function" ? await o.price(ctx(body)) : o.price) as Price));
  };
  for (const n of ADVERTISED) {
    const got = await prices("search", n);
    const c = CHAINS[n];
    if (c.kind === "evm") assert.deepEqual(got, [{ asset: c.asset.address, amount: "10000", extra: c.asset.extra }], `${n} must quote exactly one asset`);
    else
      assert.deepEqual(got, [
        { asset: "0.0.429274", amount: "10000" }, // USDC first: a "$" price never selects HBAR, and most payers hold USDC
        { asset: "0.0.0", amount: toTinybars("10000") },
      ]);
  }

  // Hedera: HBAR at the fixed rate, dynamic prices on both assets, the 0.01 HBAR floor, 0.0.x pay-to.
  const H = "hedera:testnet" as const;
  assert.equal(toTinybars("10000", 5), "5000000"); // $0.01 at 5 HBAR/USD = 0.05 HBAR
  assert.equal(toTinybars("10000", 0.5), String(HBAR_MIN_TINYBARS)); // clamped up to 0.01 HBAR
  assert.throws(() => toTinybars("10000", 0));
  assert.deepEqual(
    (await prices("research", H, { query: "q", mode: "max" })).map((p) => p.amount),
    ["500000", toTinybars("500000")],
  );
  assert.deepEqual(
    (await prices("datasets", H, { prompt: "p", target_rows: 25 })).map((p) => p.amount),
    ["500000", toTinybars("500000")],
  );
  assert.deepEqual(assetsOf(H).map((a) => a.symbol), ["USDC", "HBAR"]);
  assert.equal(apiPath(H, "/v1/search"), "/api/hedera/v1/search");
  assert.equal(explorerTx("0.0.11722455@1765000000.123456789", H), "https://hashscan.io/testnet/transaction/0.0.11722455@1765000000.123456789");
  assert.equal(explorerAddress("0.0.12345", H), "https://hashscan.io/testnet/account/0.0.12345");
  assert.match(explorerTx("0xabc", "eip155:5042002"), /\/tx\/0xabc$/);
  for (const bad of ["0x000000000000000000000000000000000000dEaD", "12345", "0.0.", "0.0.12345 ", "1.2.3"]) {
    const prev = process.env.HEDERA_PAY_TO;
    process.env.HEDERA_PAY_TO = bad;
    if (bad === "0.0.12345 ") assert.equal(payToFor(H), "0.0.12345"); // trimmed, not rejected
    else assert.throws(() => payToFor(H), /HEDERA_PAY_TO/, `accepted ${JSON.stringify(bad)}`);
    process.env.HEDERA_PAY_TO = prev;
  }

  // Slug <-> network round trip, and the composed public path.
  for (const n of NETWORKS) assert.equal(networkOfSlug(CHAINS[n].slug), n);
  assert.equal(networkOfSlug("nope"), undefined);

  // isNetwork is the allowlist /api/wallet/sign builds its EIP-712 domain from, so it must not
  // accept inherited keys. `n in CHAINS` used to let these through and then crash on CHAINS[n].
  const { isNetwork } = await import("../lib/chains");
  for (const n of NETWORKS) assert.ok(isNetwork(n));
  for (const bad of ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf", "", "eip155:9"]) {
    assert.equal(isNetwork(bad), false, `isNetwork accepted ${JSON.stringify(bad)}`);
  }
  assert.equal(apiPath("eip155:5042002", "/v1/search"), "/api/arc/v1/search");
  assert.equal(apiPath("eip155:1874", "/v1/search"), "/api/whitechain/v1/search");

  // Arc's USDC entry must match the x402 SDK's own table, or signatures verify to nobody.
  const { getDefaultAsset } = await import("@x402/evm");
  const arc = CHAINS["eip155:5042002"];
  const sdk = getDefaultAsset("eip155:5042002") as { asset: string; name: string; version: string; decimals: number };
  assert.equal(arc.asset.address.toLowerCase(), sdk.asset.toLowerCase());
  assert.deepEqual(arc.asset.extra, { name: sdk.name, version: sdk.version });
  assert.equal(arc.asset.decimals, sdk.decimals);

  // One scalar MAX_PLATFORM_PAYMENT and one shared price table are only valid while every
  // asset has the same decimals. Fail loudly rather than overcharging by 10^12.
  for (const n of NETWORKS) assert.equal(CHAINS[n].asset.decimals, 6, `${n} is not 6 decimals`);

  // Arc rejects anything under 0.01 USDC with amount_below_minimum.
  for (const [k, v] of Object.entries(PRICES)) assert.ok(BigInt(v) >= MIN_PAYMENT, `${k} below Arc minimum`);

  // SSE round trip, including chunk boundaries mid-event.
  const raw = encodeSse("step", { n: 1 }) + encodeSse("payment", { tx: "0xabc" });
  const bytes = new TextEncoder().encode(raw);
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes.slice(0, 7));
      c.enqueue(bytes.slice(7));
      c.close();
    },
  });
  const evs = [];
  for await (const e of readSse(stream)) evs.push(e);
  assert.deepEqual(evs, [{ event: "step", data: { n: 1 } }, { event: "payment", data: { tx: "0xabc" } }]);

  // Dynamic quotes.
  assert.equal(quote("research", { mode: "deep" }), "200000");
  assert.equal(quote("research", { mode: "max" }), "500000");
  assert.equal(quote("datasets", { target_rows: 25 }), "500000");
  assert.equal(quote("datasets", {}), "200000"); // default 10 rows
  assert.equal(quote("datasets", { target_rows: 9999 }), "5000000"); // clamped to 250
  assert.equal(quote("datasets", { target_rows: -3 }), "20000");
  const r = paid("research", "t", ADVERTISED[0]);
  const ra = Array.isArray(r.accepts) ? r.accepts[0] : r.accepts;
  assert.equal(typeof ra.price, "function");

  // Account-scoped TinyFish fields are stripped; agent runs are capped under our function limit.
  const ag = AgentBody.parse({ url: "x.com", goal: "g", use_vault: true, profile_id: "p", agent_config: { max_steps: 10 } });
  assert.equal("use_vault" in ag || "profile_id" in ag, false);
  assert.equal(agentPayload(ag).agent_config.max_duration_seconds, 280);

  // Apify Standby PPE: event keys, dataset-row counts, research gated behind opt-in, agent step cap.
  const { APIFY_EVENTS, APIFY_AGENT_MAX_STEPS, apifyEventFor, apifyCount, apifyRefusal, onApify, apifyResearchEnabled } =
    await import("../lib/apify");
  assert.equal(onApify(), false); // selftest is not an Apify container
  assert.equal(agentPayload(ag, false).agent_config.max_steps, 10);
  assert.equal(agentPayload(AgentBody.parse({ url: "x.com", goal: "g", agent_config: { max_steps: 500 } }), true).agent_config.max_steps, APIFY_AGENT_MAX_STEPS);
  assert.equal(agentPayload(AgentBody.parse({ url: "x.com", goal: "g" }), true).agent_config.max_steps, APIFY_AGENT_MAX_STEPS);
  assert.equal(agentPayload(AgentBody.parse({ url: "x.com", goal: "g" }), false).agent_config.max_steps, undefined);
  assert.deepEqual(APIFY_EVENTS, {
    search: "web-search",
    fetch: "web-fetch",
    browser: "browser-session",
    agent: "agent-run",
    datasets: "dataset-row",
    research: "research",
    "research-max": "research-max",
  });
  assert.equal(apifyEventFor("search"), "web-search");
  assert.equal(apifyEventFor("fetch"), "web-fetch");
  assert.equal(apifyEventFor("browser"), "browser-session");
  assert.equal(apifyEventFor("agent"), "agent-run");
  assert.equal(apifyEventFor("datasets"), "dataset-row");
  assert.equal(apifyCount("search"), 1);
  assert.equal(apifyCount("datasets", { target_rows: 25 }), 25);
  assert.equal(apifyCount("datasets", {}), 10); // default rows
  assert.equal(apifyCount("datasets", { target_rows: 9999 }), 250); // clamped
  assert.equal(apifyRefusal("search"), null);
  assert.equal(apifyRefusal("research")?.status, 404);
  assert.equal(apifyRefusal("research")?.error, "not_available_on_apify");
  const prevResearch = process.env.APIFY_ENABLE_RESEARCH;
  process.env.APIFY_ENABLE_RESEARCH = "1";
  assert.equal(apifyResearchEnabled(), true);
  assert.equal(apifyRefusal("research", { mode: "deep" }), null);
  assert.equal(apifyEventFor("research", { mode: "deep" }), "research");
  assert.equal(apifyEventFor("research", { mode: "max" }), "research-max");
  if (prevResearch === undefined) delete process.env.APIFY_ENABLE_RESEARCH;
  else process.env.APIFY_ENABLE_RESEARCH = prevResearch;

  // Suggested Console prices cover TinyFish's worst-case cost after Apify's 20% share.
  {
    const { readFileSync } = await import("node:fs");
    const ppe = JSON.parse(readFileSync(new URL("../.actor/pay_per_event.json", import.meta.url), "utf8"));
    const cost = { "agent-run": 0.016 * APIFY_AGENT_MAX_STEPS, "dataset-row": 0.1, "browser-session": 0.002 * 60, research: 2, "research-max": 3 };
    for (const [event, usd] of Object.entries(cost)) assert.ok(ppe[event].eventPriceUsd * 0.8 >= usd - 1e-9, `${event} is priced below cost`);
  }

  // Apify billing: nothing runs unless it can be paid for, and every charge has its own key.
  {
    const { apifyAdmit } = await import("../lib/apify");
    const { paidRoute } = await import("../lib/x402");
    const { NextRequest, NextResponse } = await import("next/server");
    const KEYS = ["APIFY_IS_AT_HOME", "ACTOR_RUN_ID", "APIFY_TOKEN", "APIFY_API_BASE_URL", "APIFY_USER_IS_PAYING", "ACTOR_MAX_TOTAL_CHARGE_USD"];
    const prevEnv = KEYS.map((k) => [k, process.env[k]] as const);
    const prevFetch = globalThis.fetch;
    const prevError = console.error;
    console.error = () => {}; // the refusals below log on purpose
    delete process.env.ACTOR_MAX_TOTAL_CHARGE_USD;
    process.env.APIFY_IS_AT_HOME = "1";
    process.env.APIFY_TOKEN = "tok_test";
    process.env.APIFY_API_BASE_URL = "https://apify.test";

    let run: object = {};
    let runStatus = 200;
    let chargeStatus = 201;
    let charges: { url: string; key: string; auth: string; body: Record<string, unknown> }[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({ data: run }, { status: runStatus });
      const h = init.headers as Record<string, string>;
      charges.push({ url: String(url), key: h["idempotency-key"], auth: h.Authorization, body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: chargeStatus });
    }) as typeof fetch;

    const flat = (eventPriceUsd: number) => ({ eventPriceUsd });
    const pricingInfo = {
      pricingPerEvent: {
        actorChargeEvents: {
          "web-search": flat(0.01),
          "dataset-row": flat(0.15),
          "agent-run": { eventTieredPricingUsd: { FREE: { tieredEventPriceUsd: 0.5 }, GOLD: { tieredEventPriceUsd: 0.4 } } },
        },
      },
    };
    let n = 0;
    const start = (r: object, paying = true) => {
      process.env.ACTOR_RUN_ID = `run_${++n}`; // billing is cached per run id
      process.env.APIFY_USER_IS_PAYING = paying ? "1" : "";
      run = { pricingInfo, ...r };
      charges = [];
    };
    const req = (id?: string) => ({ headers: new Headers(id ? { "x-actor-request-id": id } : {}) });
    const outcome = async (...args: Parameters<typeof apifyAdmit>) => (await apifyAdmit(...args)).refused?.error ?? "ok";

    // A repeated X-Actor-Request-ID still pays for every call, end to end through the route.
    start({ options: { maxTotalChargeUsd: 0.03 } });
    let handled = 0;
    let handlerStatus = 200;
    const route = paidRoute("search", "t", async () => {
      handled++;
      return NextResponse.json({ results: [] }, { status: handlerStatus });
    });
    const call = () =>
      route(new NextRequest("http://x/api/arc/v1/search?query=q", { headers: { "x-actor-request-id": "same" } }), {
        params: Promise.resolve({ chain: "arc" }),
      });
    assert.equal((await call()).status, 200);
    assert.equal((await call()).status, 200);
    assert.equal(charges.length, 2);
    assert.notEqual(charges[0].key, charges[1].key);
    assert.ok(!charges[0].key.includes("same"));
    assert.equal(charges[0].url, `https://apify.test/v2/actor-runs/run_${n}/charge`);
    assert.equal(charges[0].auth, "Bearer tok_test");
    assert.deepEqual(charges[0].body, { eventName: "web-search", count: 1 }); // caller-owned run: no request id
    // A failed call gives its reservation back; the third success then uses up the limit.
    handlerStatus = 502;
    assert.equal((await call()).status, 502);
    handlerStatus = 200;
    assert.equal((await call()).status, 200);
    const over = await call();
    assert.equal(over.status, 402);
    assert.equal((await over.json()).error, "spending_limit_reached");
    assert.equal(handled, 4); // the refused call never reached the handler
    assert.equal(charges.length, 3);

    // A charge that fails withholds the result.
    start({});
    chargeStatus = 400;
    assert.equal((await call()).status, 402);
    chargeStatus = 201;

    // The whole dataset must fit, counting what the run was charged before this container started.
    start({ options: { maxTotalChargeUsd: 1 } });
    assert.equal(await outcome(req(), "datasets", { target_rows: 250 }), "spending_limit_reached");
    start({ options: { maxTotalChargeUsd: 1 }, chargedEventCounts: { "dataset-row": 6 } });
    assert.equal(await outcome(req(), "datasets", { target_rows: 1 }), "spending_limit_reached");
    assert.equal(await outcome(req(), "search"), "ok");
    // Parallel calls can't share one budget.
    start({ options: { maxTotalChargeUsd: 1.5 } });
    const parallel = await Promise.all([1, 2, 3].map(() => outcome(req(), "datasets", { target_rows: 10 })));
    assert.deepEqual(parallel.sort(), ["ok", "spending_limit_reached", "spending_limit_reached"]);
    // Tiered events are held at their dearest tier; a zero limit is a limit; the env var is the fallback.
    start({ options: { maxTotalChargeUsd: 0.45 } });
    assert.equal(await outcome(req(), "agent"), "spending_limit_reached");
    start({ options: { maxTotalChargeUsd: 0 } });
    assert.equal(await outcome(req(), "search"), "spending_limit_reached");
    process.env.ACTOR_MAX_TOTAL_CHARGE_USD = "0.005";
    start({});
    assert.equal(await outcome(req(), "search"), "spending_limit_reached");
    delete process.env.ACTOR_MAX_TOTAL_CHARGE_USD;
    start({});
    assert.equal(await outcome(req(), "datasets", { target_rows: 250 }), "ok"); // no limit set
    assert.equal(await outcome(req(), "browser"), "billing_unavailable"); // no price in Console

    // Free plan: search only, on the caller's own run and in the shared free-user pool.
    start({}, false);
    assert.equal(await outcome(req(), "search"), "ok");
    for (const p of ["agent", "datasets", "browser"] as const) assert.equal(await outcome(req(), p), "paid_plan_required");
    start({ standby: { deployment: "MULTI_TENANT_FREE_USERS" } }); // the operator's own plan must not count
    assert.equal(await outcome(req("r"), "agent"), "paid_plan_required");

    // Shared runs carry no prices or limit of their own: Apify applies them per request id.
    start({ standby: { deployment: "MULTI_TENANT_PAYING_USERS" }, pricingInfo: undefined }, false);
    assert.equal(await outcome(req(), "agent"), "missing_request_id");
    const shared = await apifyAdmit(req("req_abc"), "datasets", { target_rows: 25 });
    assert.ok(!shared.refused);
    await shared.charge();
    assert.deepEqual(charges[0].body, { eventName: "dataset-row", count: 25, requestId: "req_abc" });

    // Apify unreachable: refuse, then recover on the next request.
    start({});
    runStatus = 500;
    assert.equal(await outcome(req(), "search"), "billing_unavailable");
    runStatus = 200;
    assert.equal(await outcome(req(), "search"), "ok");

    globalThis.fetch = prevFetch;
    console.error = prevError;
    for (const [k, v] of prevEnv) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  assert.equal("prior_run_id" in ResearchBody.parse({ query: "q", prior_run_id: "x", session_id: "y" }), false);
  assert.equal(DatasetBody.safeParse({ target_rows: 5 }).success, false); // needs prompt or spec
  assert.equal(DatasetBody.parse({ prompt: "cafes in Oakland" }).target_rows, 10);

  // Agent SSE relay: COMPLETED resolves, FAILED throws.
  const sse = (lines: object[]) =>
    new Response(lines.map((l) => `data: ${JSON.stringify(l)}\n\n`).join("") + ": ping\n\n");
  const seen: string[] = [];
  const ok = await relayAgent(sse([{ type: "STARTED" }, { type: "HEARTBEAT" }, { type: "COMPLETE", status: "COMPLETED", result: { a: 1 } }]), (e) => seen.push(e));
  assert.deepEqual(seen, ["started"]); // COMPLETE carries the result: the caller emits it after payment
  assert.deepEqual((ok as { result: unknown }).result, { a: 1 });
  await assert.rejects(relayAgent(sse([{ type: "COMPLETE", status: "FAILED", error: "boom" }]), () => {}), /boom/);
  await assert.rejects(relayAgent(sse([{ type: "STARTED" }]), () => {}), /ended before/);

  // Playground form -> request: defaults are valid for every endpoint; mapping rules hold.
  const { buildRequest, DEFAULTS, FIELDS } = await import("../lib/playground");
  for (const id of Object.keys(FIELDS)) {
    const r = buildRequest(id, DEFAULTS[id]);
    assert.ok(!("error" in r), `defaults for ${id}: ${"error" in r ? r.error : ""}`);
  }
  const s1 = buildRequest("search", { query: " x402 ", location: "us", page: "", include_thumbnail: true });
  assert.ok(!("error" in s1));
  assert.equal(s1.url, "/v1/search?query=x402&location=US&include_thumbnail=true"); // suffix; caller adds the chain prefix
  const a1 = buildRequest("agent", { url: "x.com", goal: "g", "agent_config.max_steps": "12", "proxy_config.country_code": "de" });
  assert.ok(!("error" in a1));
  assert.deepEqual(a1.body, { url: "x.com", goal: "g", agent_config: { max_steps: 12 }, proxy_config: { country_code: "DE", enabled: true } });
  const f1 = buildRequest("fetch", { urls: "https://a.com\nhttps://b.com", include_selectors: "article, main" });
  assert.ok(!("error" in f1));
  assert.deepEqual(f1.body, { urls: ["https://a.com", "https://b.com"], include_selectors: ["article", "main"] });
  const b1 = buildRequest("browser", { "proxy_config.enabled": true });
  assert.ok(!("error" in b1));
  assert.deepEqual(b1.body, { proxy_config: { enabled: false } }); // "direct egress" checkbox
  assert.equal("error" in buildRequest("agent", { url: "x", goal: "g", "agent_config.max_steps": "1.5" }), true);
  assert.equal("error" in buildRequest("agent", { url: "x", goal: "g", output_schema: "{bad" }), true);
  assert.equal("error" in buildRequest("agent", { url: "x", goal: "g", "agent_config.max_duration_seconds": "900" }), true); // >280
  assert.equal("error" in buildRequest("datasets", { prompt: "cafes", target_rows: "300" }), true);
  assert.equal("error" in buildRequest("search", { query: "q", recency_minutes: "5", after_date: "2026-01-01" }), true);
  const d1 = buildRequest("datasets", { prompt: "x", spec: '{"name":"n","description":"d","columns":[{"name":"a"}]}', follow: true });
  assert.ok(!("error" in d1));
  assert.equal("prompt" in d1.body || "follow" in d1.body, false); // spec wins, local fields never sent

  const { upstreamFailure, UpstreamError } = await import("../lib/tinyfish");
  const why = async (s: number, body: unknown) => (await upstreamFailure(new UpstreamError(s, body)).json()).reason;
  assert.equal(await why(503, { error: "TINYFISH_API_KEY is not configured" }), "operator_key_missing");
  assert.equal(await why(401, null), "operator_key_rejected");
  assert.equal(await why(402, null), "operator_out_of_credits");
  assert.equal(await why(503, null), "upstream_busy");

  // Bazaar discovery docs for every endpoint pass the official validator.
  const { discovery } = await import("../lib/x402");
  const { validateDiscoveryExtension } = await import("@x402/extensions/bazaar");
  const { ENDPOINTS } = await import("../lib/pricing");
  for (const e of ENDPOINTS) {
    const ext = structuredClone(Object.values(discovery(e.id as Parameters<typeof discovery>[0]))[0]);
    (ext.info.input as { method?: string }).method = e.method; // what bazaarResourceServerExtension adds per request
    const v = validateDiscoveryExtension(ext);
    assert.ok(v.valid, `bazaar ${e.id}: ${JSON.stringify(v.errors)}`);
  }

  // Platform wallet: key encryption is bound to the user, signing policy, and the signature
  // must equal what the official x402 EVM client gets from a normal wallet.
  process.env.WALLET_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
  const w = await import("../lib/wallet");
  const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");
  const { ExactEvmScheme: ExactClient } = await import("@x402/evm/exact/client");
  const pk = generatePrivateKey();
  assert.equal(w.decrypt(w.encrypt(pk, "u1"), "u1"), pk);
  assert.throws(() => w.decrypt(w.encrypt(pk, "u1"), "u2")); // row swapped to another user
  const acct = privateKeyToAccount(pk);
  const shop = "0x000000000000000000000000000000000000dEaD";
  // Per chain: the custodial signature must equal what the official x402 client produces from an
  // ordinary wallet on that same chain. Run per network, because the whole risk here is signing
  // one chain's payment under another chain's EIP-712 domain.
  const sigs = new Map<string, string>();
  for (const n of EVM_NETWORKS) {
    const c = CHAINS[n];
    const reqs = { scheme: "exact", network: n, asset: c.asset.address, amount: "50000", payTo: shop, maxTimeoutSeconds: 300, extra: c.asset.extra };
    let captured: { primaryType: string; message: Record<string, unknown> } | null = null;
    let direct = "";
    const capture = { address: acct.address, signTypedData: async (m: Parameters<typeof acct.signTypedData>[0]) => { captured = m as never; return (direct = await acct.signTypedData(m)); } };
    await new ExactClient(capture as never).createPaymentPayload(2, reqs as never);
    const m = captured!.message as Record<string, unknown>;
    const chk = w.checkAuthorization({ to: String(m.to), value: String(m.value), validAfter: String(m.validAfter), validBefore: String(m.validBefore), nonce: String(m.nonce), network: n }, acct.address, shop);
    assert.ok("message" in chk, "error" in chk ? chk.error : "");
    assert.equal(chk.network, n);
    assert.equal(await w.signWithKey(pk, chk.message!, n), direct, `${n} custodial signature differs from a normal wallet`);
    sigs.set(n, direct);
  }
  // Same payment, different chain => different signature. This is what makes cross-chain replay
  // impossible, and it only holds because chainId is inside the domain.
  assert.equal(new Set(sigs.values()).size, EVM_NETWORKS.length, "signatures collide across chains");

  const base = { to: shop, value: "50000", validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: "0x" + "ab".repeat(32), network: NETWORKS[0] };
  assert.ok("error" in w.checkAuthorization({ ...base, to: "0x1111111111111111111111111111111111111111" }, acct.address, shop)); // other recipient
  assert.ok("error" in w.checkAuthorization({ ...base, value: "999999999" }, acct.address, shop)); // over cap
  assert.ok("error" in w.checkAuthorization({ ...base, validBefore: "99999999999" }, acct.address, shop)); // too long-lived
  assert.ok("error" in w.checkAuthorization({ ...base, nonce: "0x12" }, acct.address, shop));
  // Hedera is a known chain the custodial EVM key must still refuse: it can't sign a Hedera transfer.
  assert.match(String((w.checkAuthorization({ ...base, network: "hedera:testnet" }, acct.address, shop) as { error?: string }).error), /EVM/);
  // An unknown chain must be refused outright, never signed under some other chain's domain.
  assert.ok("error" in w.checkAuthorization({ ...base, network: "eip155:1" }, acct.address, shop));
  assert.ok("error" in w.checkAuthorization({ ...base, network: "" }, acct.address, shop));

  // Platform wallet on Hedera: the same secp256k1 key owns a 0.0.x account (EVM alias = the 0x
  // address), and the server-built transfer pays exactly payTo, from the user, naming the fee payer.
  {
    const ha = await import("../lib/hedera-account");
    // Switched off must be explained, never silently null (the chip showed nothing in production).
    const saved = [process.env.HEDERA_OPERATOR_ID, process.env.HEDERA_OPERATOR_KEY];
    delete process.env.HEDERA_OPERATOR_ID;
    delete process.env.HEDERA_OPERATOR_KEY;
    assert.match(String(ha.hederaDisabledReason()), /HEDERA_OPERATOR_ID \/ HEDERA_OPERATOR_KEY/);
    process.env.HEDERA_OPERATOR_ID = "0.0.2";
    process.env.HEDERA_OPERATOR_KEY = "x";
    assert.equal(ha.hederaDisabledReason(), null);
    [process.env.HEDERA_OPERATOR_ID, process.env.HEDERA_OPERATOR_KEY] = saved;
    if (saved[0] === undefined) delete process.env.HEDERA_OPERATOR_ID;
    if (saved[1] === undefined) delete process.env.HEDERA_OPERATOR_KEY;
    const { Transaction, TransferTransaction } = await import("@hiero-ledger/sdk");
    const hk = ha.userHederaKey(pk);
    assert.equal(`0x${hk.publicKey.toEvmAddress()}`.toLowerCase(), acct.address.toLowerCase(), "Hedera key must alias the user's 0x address");
    const H = "hedera:testnet";
    const ok = { network: H, asset: "0.0.429274", amount: "10000", payTo: "0.0.12345", feePayer: "0.0.11722455" };
    const chk = ha.checkHederaAuthorization(ok, "0.0.12345", "0.0.11722455");
    assert.ok(!("error" in chk), "error" in chk ? chk.error : "");
    const refuse = (patch: Partial<typeof ok>, why: RegExp) =>
      assert.match(String((ha.checkHederaAuthorization({ ...ok, ...patch }, "0.0.12345", "0.0.11722455") as { error?: string }).error), why);
    refuse({ payTo: "0.0.666" }, /HEDERA_PAY_TO/);
    refuse({ feePayer: "0.0.666" }, /fee payer/);
    refuse({ asset: "0.0.999999" }, /asset/);
    refuse({ amount: String(w.MAX_PLATFORM_PAYMENT + BigInt(1)) }, /amount/);
    refuse({ asset: "0.0.0", amount: String(BigInt(toTinybars(String(w.MAX_PLATFORM_PAYMENT))) + BigInt(1)) }, /amount/);
    refuse({ amount: "0" }, /amount/);
    refuse({ amount: "1.5" }, /integer/);
    refuse({ network: "eip155:5042002" }, /Hedera/);
    assert.ok(!("error" in ha.checkHederaAuthorization({ ...ok, asset: "0.0.0", amount: toTinybars("10000") }, "0.0.12345", "0.0.11722455")));

    // USDC association: Circle's faucet refuses accounts without an explicit record. The tx must
    // name the user's account and exactly the chain's USDC, be paid by the operator, and carry
    // the account owner's signature.
    {
      const { AccountId, TokenAssociateTransaction } = await import("@hiero-ledger/sdk");
      const assoc = ha.buildUsdcAssociation("0.0.4242", hk, AccountId.fromString("0.0.2"));
      const signedAssoc = Transaction.fromBytes((await assoc.sign(hk)).toBytes());
      assert.ok(signedAssoc instanceof TokenAssociateTransaction);
      const ta = signedAssoc as InstanceType<typeof TokenAssociateTransaction>;
      assert.equal(ta.accountId!.toString(), "0.0.4242");
      assert.deepEqual(ta.tokenIds!.map(String), ["0.0.429274"]);
      assert.equal(ta.transactionId!.accountId!.toString(), "0.0.2", "operator pays");
      assert.ok(hk.publicKey.verifyTransaction(signedAssoc), "account owner must sign");
      assert.ok(ha.alreadyAssociated("TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT"));
      assert.ok(!ha.alreadyAssociated("INSUFFICIENT_PAYER_BALANCE"));
    }

    const b64 = await ha.buildSignedTransfer(hk, "0.0.4242", chk as Exclude<typeof chk, { error: string }>);
    const tx = Transaction.fromBytes(Buffer.from(b64, "base64"));
    assert.ok(tx instanceof TransferTransaction, "must be a plain TransferTransaction");
    assert.equal(tx.transactionId!.accountId!.toString(), "0.0.11722455", "transaction id must name the fee payer");
    const moves = [...(tx as InstanceType<typeof TransferTransaction>).tokenTransfers].flatMap(([token, m]) =>
      [...m].map(([who, amt]) => `${token}:${who}:${amt}`),
    );
    assert.deepEqual(moves.sort(), ["0.0.429274:0.0.12345:10000", "0.0.429274:0.0.4242:-10000"]);
    assert.equal((tx as InstanceType<typeof TransferTransaction>).hbarTransfers.size, 0);
    assert.ok(hk.publicKey.verifyTransaction(tx), "user's key must have signed it");
  }

  // Wallet-unavailable hints: each cause must point at its own fix, never at "signed out".
  assert.match(w.walletErrorHint("DATABASE_URL is not set"), /DATABASE_URL/);
  assert.match(w.walletErrorHint('relation "wallets" does not exist'), /db:push/);
  assert.match(w.walletErrorHint("WALLET_ENCRYPTION_KEY must be 32 bytes, base64"), /WALLET_ENCRYPTION_KEY/);
  assert.match(w.walletErrorHint("ECONNREFUSED"), /server logs/);
  // Drizzle hides the Postgres error in `cause`: the hint must still find it (production bug).
  const wrapped = new Error('Failed query: select "hedera_account_id" from "wallets"', {
    cause: Object.assign(new Error('column "hedera_account_id" does not exist'), { code: "42703" }),
  });
  assert.match(w.walletErrorHint(w.errorText(wrapped)), /db:push/);
  assert.match(w.walletErrorHint(w.errorText(new Error("Failed query", { cause: Object.assign(new Error('relation "wallets" does not exist'), { code: "42P01" }) }))), /db:push/);

  // Every URL a handler hands back must be composed with apiPath. Production once renamed the
  // routes but kept `poll_url: `/api/v1/research/${id}``, so every paid research/dataset/browser
  // call returned a 404 link. A static check, because reproducing it needs a real payment.
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const full = `${dir}/${f}`;
      return statSync(full).isDirectory() ? walk(full) : full.endsWith("route.ts") ? [full] : [];
    });
  const routeFiles = walk("app/api");
  assert.ok(routeFiles.length >= 13, `expected the route tree, found ${routeFiles.length} files`);
  for (const f of routeFiles) {
    const src = readFileSync(f, "utf8");
    for (const line of src.split("\n")) {
      if (!/_url(_|\b)|_url:/.test(line) || line.trimStart().startsWith("//") || line.includes("cdp_url") || line.includes("base_url")) continue;
      if (!/_url(s)?\s*[:=]/.test(line)) continue;
      if (line.includes("apiPath(")) continue; // composed from the registry, which is the point
      // Otherwise a literal API path is being handed out, and it will not carry the chain.
      if (/["`]\/(api|v1)\//.test(line)) {
        assert.fail(`${f}: hands out a hardcoded API path, use apiPath(): ${line.trim()}`);
      }
    }
    // And no route may name the retired prefix at all.
    assert.ok(!src.includes("/api/v1/") || f.includes("[...path]"), `${f} still references /api/v1/`);
  }

  // Proxy matcher: every page runs the OAuth verifier exchange, /api/* stays out of it.
  // `/` must stay matched so the Apify readiness probe can short-circuit in proxy.ts.
  const { config: proxy } = await import("../proxy");
  const matched = (p: string) => new RegExp(`^${proxy.matcher[0]}$`).test(p);
  for (const p of ["/", "/playground", "/docs", "/docs/api/search", "/dashboard", "/llms.txt", "/apikeys"]) {
    assert.ok(matched(p), `${p} skips the proxy, so Google sign-in from it would not set a session`);
  }
  for (const p of ["/api/arc/v1/search", "/api/whitechain/v1/search", "/api/wallet", "/_next/static/chunk.js"]) {
    assert.ok(!matched(p), `${p} should not pay for a session round-trip`);
  }
  assert.ok(matched("/"), "Apify readiness probe hits GET / through the proxy");

  // Live x402 check (opt-in): X402_CHECK_URL=http://localhost:3000 pnpm selftest
  const live = process.env.X402_CHECK_URL;
  if (live) {
    const { facilitators } = await import("../lib/x402");
    const { decodePaymentRequiredHeader } = await import("@x402/core/http");
    // Every advertised network must be served by ITS facilitator (each chain's resource server
    // knows only that one), or initialize() throws RouteConfigurationError for that chain.
    const { facilitatorUrlFor } = await import("../lib/chain-guard");
    for (const n of ADVERTISED) {
      const { kinds } = await facilitators.get(facilitatorUrlFor(n))!.getSupported();
      assert.ok(kinds.some((k) => k.scheme === "exact" && k.network === n), `${facilitatorUrlFor(n)} does not serve exact/${n}`);
    }
    // The regression that started this: each chain's own path must quote ONLY that chain.
    // Previously one path quoted whatever the server felt like and a client set to Arc got USDT.
    let acc!: { network: string; asset: string; payTo: string; extra: unknown };
    let lastReq!: { extensions?: { bazaar?: unknown } };
    for (const n of ADVERTISED) {
      const u: string = `${live}${apiPath(n, "/v1/search")}?query=x402`;
      const res402: Response = await fetch(u);
      assert.equal(res402.status, 402, `${u} should be 402`);
      const pr = decodePaymentRequiredHeader(res402.headers.get("payment-required") ?? "");
      assert.equal(pr.x402Version, 2);
      const c = CHAINS[n];
      assert.deepEqual(pr.accepts.map((a) => a.asset), assetsOf(n).map((a) => a.address), `${u} must quote only ${c.label}'s assets`);
      for (const a of pr.accepts) assert.equal(a.network, n, `${u} quoted ${a.network}`);
      lastReq = pr;
      acc = pr.accepts[0];
      if (c.kind === "evm") {
        assert.equal(acc.asset.toLowerCase(), c.asset.address.toLowerCase());
        assert.deepEqual(acc.extra, c.asset.extra, `${n} advertises the wrong EIP-712 domain`);
        assert.match(acc.payTo, /^0x[0-9a-fA-F]{40}$/);
      } else {
        // Copied from the facilitator's /supported by the resource server; without it no payer can sign.
        for (const a of pr.accepts) assert.match(String((a.extra as { feePayer?: unknown })?.feePayer), /^0\.0\.\d+$/, `${u} lacks extra.feePayer`);
        assert.match(acc.payTo, /^0\.0\.\d+$/);
      }
    }
    // The pre-multi-chain path is gone and must say so rather than quoting a chain.
    const gone = await fetch(`${live}/api/v1/search?query=x402`);
    assert.equal(gone.status, 410, "/api/v1/* must answer Gone, not quote a chain");
    const goneBody = await gone.json();
    assert.equal(goneBody.error, "endpoint_moved");
    assert.deepEqual(goneBody.paths, ADVERTISED.map((n) => apiPath(n, "/v1/search")));
    const bogus = await fetch(`${live}/api/nope/v1/search?query=x402`);
    assert.equal(bogus.status, 404);
    // Free follow-ups must reject a bogus chain too, or every resource gains unlimited aliases.
    // browser/[id] only accepts DELETE; the wrong verb would 405 before the chain guard runs.
    const freeRoutes: [string, string][] = [
      ["GET", "/v1/research/res_x"],
      ["GET", "/v1/research/res_x/events"],
      ["GET", "/v1/datasets/ds_x"],
      ["GET", "/v1/datasets/ds_x/rows"],
      ["DELETE", "/v1/browser/b_x"],
    ];
    for (const [method, u] of freeRoutes) {
      const r: Response = await fetch(`${live}/api/nope${u}`, { method });
      assert.equal(r.status, 404, `/api/nope${u} must 404 on an unknown chain`);
      assert.equal((await r.json()).error, "unknown_chain", `/api/nope${u} reached upstream`);
    }
    // operationId is unique per document, and each endpoint now appears once per chain.
    const spec = await (await fetch(`${live}/api/openapi`)).json();
    const ids = Object.values(spec.paths as Record<string, Record<string, { operationId?: string }>>)
      .flatMap((ops) => Object.values(ops).map((o) => o.operationId))
      .filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, `duplicate operationIds: ${ids.filter((x, i) => ids.indexOf(x) !== i).join(",")}`);
    const bz = (lastReq.extensions?.bazaar ?? {}) as { info?: { input?: { method?: string; queryParams?: unknown } } };
    assert.equal(bz.info?.input?.method, "GET", "402 lacks enriched bazaar extension");
    console.log(`live x402 ok: facilitator + 402 from ${live} (payTo ${acc.payTo})`);
  }

  console.log("selftest ok");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

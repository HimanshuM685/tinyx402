import "server-only";
import type { z } from "zod";
import type { AgentBody } from "./schemas";
import { readSse, type Emit } from "./sse";
import { APIFY_AGENT_MAX_STEPS, onApify } from "./apify";

// Our functions live at most 300s (Vercel Hobby), so cap the run below that.
// On Apify a run is one flat event, so steps (TinyFish bills each one) are capped too.
export function agentPayload(input: z.infer<typeof AgentBody>, apify = onApify()) {
  const steps = input.agent_config?.max_steps;
  return {
    ...input,
    api_integration: "tinyx402",
    agent_config: {
      ...input.agent_config,
      max_duration_seconds: Math.min(input.agent_config?.max_duration_seconds ?? 280, 280),
      ...(apify && { max_steps: Math.min(steps ?? APIFY_AGENT_MAX_STEPS, APIFY_AGENT_MAX_STEPS) }),
    },
  };
}

type AgentEvent = { type: string; status?: string; result?: unknown; error?: string; run_id?: string };

/**
 * Relay TinyFish run-sse events; resolve with the COMPLETE event if COMPLETED, throw otherwise.
 * COMPLETE itself is NOT emitted: it carries the result, so the caller sends it only after the
 * payment settled (x402) or the event was charged (Apify). Emitting it first gave the result away
 * whenever settlement then failed.
 */
export async function relayAgent(upstream: Response, emit: Emit) {
  for await (const { data } of readSse(upstream.body!)) {
    const ev = data as AgentEvent;
    if (!ev?.type || ev.type === "HEARTBEAT") continue;
    if (ev.type !== "COMPLETE") emit(ev.type.toLowerCase(), ev);
    if (ev.type === "COMPLETE") {
      if (ev.status === "COMPLETED") return ev;
      throw new Error(ev.error || `Run ${ev.status?.toLowerCase()}`);
    }
  }
  throw new Error("Upstream stream ended before the run completed");
}

# Selixes launch pack — AI agencies

Selixes is an MIT-licensed, self-hosted AI reliability gateway. It sits between your application and your model providers and keeps agent sessions alive when an upstream stream stalls.

## Problem

Standard HTTP retries restart a response from zero. When a provider drops mid-stream, an agent can restart the whole run, the customer waits again, and the tokens already generated are paid for twice.

## What Selixes does

- Detects upstream silence and speculatively connects a standby provider.
- Splices the remaining suffix into the open client socket; the client does not reconnect.
- Rolling-hash trajectory inspection halts repetitive tool loops with HTTP 422 `AGENT_LOOP_HALTED` instead of 429, so clients stop instead of retrying.
- Optional in-VPC semantic cache, budget caps, and local Ollama continuity.

Measured locally (see `BENCHMARK_REAL.md`): 22.3 µs median loop-detection overhead, 2.17 ms p99 routing, about 232 ms failover.

## Post

A provider stalls in the middle of a client demo. Most "retry" logic restarts the response from zero: the customer waits again, and you pay for the same tokens twice.

Selixes watches the gap between tokens, brings up a standby provider, and splices the remaining suffix into the open socket. No reconnect. No visible retry.

It also stops the quieter failure: a tool loop that keeps burning tokens. Repetitive trajectories return HTTP 422 `AGENT_LOOP_HALTED` so the client stops instead of retrying.

MIT-licensed and self-hosted. Docs: github.com/selixes/gateway

## Thread

1. A provider dropped mid-answer in a local test. The agent kept going and the client never saw a retry. Here's how.
2. An SSE response that dies partway through cannot be replayed without paying for the first part again. Most retry logic restarts the whole run.
3. Selixes watches the gap between tokens. On a stall it pre-warms a standby provider, then splices the suffix into the open socket.
4. The other failure is quieter: a tool loop that keeps spending. Selixes returns 422 `AGENT_LOOP_HALTED` instead of 429, so the client stops.
5. Everything runs in your VPC: semantic cache, budget caps, local Ollama continuity. MIT-licensed.

## CTA

Request a free reliability audit: https://selixes.com/contact

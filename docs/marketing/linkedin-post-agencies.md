# LinkedIn post — agency operators

If you ship AI voice agents or automations for clients, the first production incident is rarely a bad answer. It is a provider that stalls mid-response.

The client hears silence. Your retry logic restarts the run. The tokens already generated are gone, and the user waits again.

Selixes is an MIT-licensed, self-hosted reliability gateway for that exact failure:

- Mid-stream failover that splices the remaining response into the open client socket.
- Rolling-hash loop detection that halts repetitive tool loops with HTTP 422 `AGENT_LOOP_HALTED`.
- Optional in-VPC semantic cache, budget caps, and local Ollama continuity.

Local benchmarks: 22.3 µs median loop-detection overhead, 2.17 ms p99 routing, about 232 ms failover. Details in `BENCHMARK_REAL.md`.

If you are running agents in client production, we will review one workflow and send back a short reliability audit at no cost.

Request one at https://selixes.com/contact

Docs and self-hosting: github.com/selixes/gateway

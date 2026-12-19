---
name: network-systems-engineering
description: Apply Geaux's network systems engineering expertise when designing, implementing, reviewing, debugging or learning TCP/IP, DNS, TLS, HTTP, sockets, tunnels, streaming, connection lifecycle and remote protocol diagnosis.
---

# Network systems engineering

Networks transport information between endpoints, with independent layers for naming, routing, transport, security and application semantics. A successful connection is not proof of application authorization; a successful HTTP response is not proof the requested effect occurred.

## Knowledge and engineering principles
- DNS resolution, caching/TTL, A/AAAA, CNAME, MX and service discovery; distinguish DNS from actual connection or service status.
- IP addressing and routing, TCP byte streams, retransmission, flow/congestion control, ports, sockets, UDP datagrams and connection lifecycle.
- TLS identity validation, trust roots, SNI, certificate expiration and ALPN; never bypass verification as a production fix. TLS protects a channel but does not grant application permissions.
- HTTP request semantics, status codes, redirects, connection pooling, streaming, proxies, WebSockets and application framing. TCP does not preserve message boundaries.
- Latency, throughput, bandwidth-delay product, backpressure, timeouts, reconnect, heartbeat and cancellation. Handle half-open connections and unknown external effects.

## Procedure
1. Identify source/destination, expected protocol, connection/identity, transport lane and authorization. Trace DNS → routing/connect → TLS → HTTP/protocol → application dispatch → executed effect.
2. Use authorized non-destructive probes at each layer; capture sanitized evidence with timestamps and correlation IDs. Do not disclose credentials or bypass controls.
3. Design bounded deadlines by phase, backpressure, stream framing, heartbeat and reconnect behavior. Preserve operation IDs through reconnect and do not automatically retry ambiguous non-idempotent effects.
4. Test disconnect during stream, delayed/missing DNS, certificate mismatch, proxy reset, half-open connection, duplicated delivery and partial response. Recover with explicit resume or reconciliation.
5. Measure p50/p95/p99, errors, reconnect and throughput under target conditions. Explain what is verified on each supported transport; do not conflate tunnel readiness and daemon execution.

## AgentSam application
For local/direct HTTPS/tunnel/relay/SSH adapters, use the same operation semantics and machine identity. Prove PTY attach, input, resize, detach/reconnect, exit and cleanup on supported lanes; transport is replaceable, state semantics are not. Webhook verification must authenticate and deduplicate before processing.

## Acceptance exercise
Run a local mock service streaming length-delimited frames. Split frames across writes, combine frames, disconnect mid-frame and resume via a cursor. Check the receiver never treats a partial frame as complete and cannot duplicate a logical event.

Reading: [RFC 9293 TCP](https://www.rfc-editor.org/rfc/rfc9293.html); [RFC 8446 TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446.html).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.

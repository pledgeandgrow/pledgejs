---
"pledgestack-server": minor
"pledgestack-shared": minor
"@pledgestack/kit": minor
---

Operations (ROADMAP-2 goals 182, 183). Graceful shutdown: the Node server answers `/ready` with 503 as soon as SIGTERM/SIGINT arrives (`/health` stays the liveness probe and no longer double-encodes its JSON), keeps serving for `shutdownDrainMs` / `PLEDGE_SHUTDOWN_DRAIN_MS`, closes idle keep-alive sockets, lets in-flight requests finish, then runs `onShutdown` hooks (`startNodeServer({ onShutdown })` or the process-wide `onShutdown(fn)`); kit queues get `queue.shutdown()`, which stops polling and waits for running jobs. OpenTelemetry: kit actions, every DB query (statement text only, never bound values) and jobs are spans in the request's trace (`traceSpan` hooks in `pledgestack-shared`, registered by `initTracing`); a job continues the trace it was enqueued in (`traceparent` on the job record); incoming W3C `traceparent` headers are continued; `exporter` accepts a function receiving the OTLP/JSON export request (an in-process collector), and exports now carry span kinds and the instrumentation scope.

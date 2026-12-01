# ADR 0006: Eden Treaty for end-to-end API types

- **Status:** accepted
- **Date:** 2026-11-14

## Context

Two consumers share the HTTP API: the dashboard (browser) and the CLI (a few offline paths). The
classic failure mode of a hand-written REST client is drift: the server adds a field or renames an
error, the client compiles fine, and the bug surfaces at runtime in the browser. The spec requires
Eden Treaty type inference between the apps.

## Decision

- The API package exports the **type of the whole Elysia app**
  (`export type App = ReturnType<typeof createApp>`). There is no OpenAPI document and no
  code-generation step.
- The dashboard builds its client with `@elysiajs/eden`: `edenFetch<App>("")` (empty base URL — the
  dashboard is served same-origin by the API). Every route, parameter, body, and response —
  including every error status — is inferred from the app type.
- The dashboard talks to the API exclusively through a small `call()` wrapper around the Eden
  client, which turns Eden's `{ data, error, status }` result into a resolved value or a structured
  `ApiError`.
- Because the response schemas in `schemas.ts` double as the Eden contract, the API must declare
  every status it can produce; the shared `errorResponses` map is spread into every route for
  exactly this reason.

## Alternatives considered

1. **Hand-written client + DTO types.** Rejected: it is the drift the spec asks us to eliminate,
   duplicated in two packages.
2. **OpenAPI generation.** Rejected: an extra toolchain and a generated artifact to keep in sync;
   Elysia + Eden already derive the same contract directly from types, with no document as an
   intermediate.
3. **GraphQL / RPC.** Rejected: one local consumer, a fixed resource set; a general query language
   would be overengineering (spec §28).

## Consequences

- A breaking API change is a **compile error in the dashboard**, not a runtime surprise — the
  typecheck gate is the contract test.
- The dashboard must be honest about error handling: routes type-check against the full
  `errorResponses` set, so screens actually handle failures.
- `App` type inference is a build-time cost in the dashboard (Elysia's generated types are deep);
  `aot: false` keeps the _server_ fast, and the dashboard pays the inference cost only in its own
  build.
- Eden is pinned to the same minor as Elysia so the app type stays consumable.

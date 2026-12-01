# ADR 0002: Elysia web framework

- **Status:** accepted
- **Date:** 2026-11-14

## Context

The local API needs: a typed route surface, request/response validation, lifecycle hooks for the
security gate (Host/Origin/token), a catch-all for static dashboard serving, and — critically — a
type that the dashboard can consume for end-to-end inference (ADR 0006). The framework must run
natively on Bun.

## Decision

- **Elysia** (1.4) is the HTTP framework. It is the only framework designed around Bun, so it runs
  on `Bun.serve` with no adapter layer and exposes a first-class TypeScript app type that Eden
  consumes directly.
- Routes are organized as **modules** (one Elysia instance per resource: accounts, imports,
  relationships, snapshots, operations, privacy, browser, health), each registered with `.use()` in
  `createApp`.
- Validation and response schemas use Elysia's TypeBox codecs (`t.Object`…) in a single
  `schemas.ts`, shared as the source of the Eden client types.
- `aot: false` (instant startup, no build cache); `serve.maxRequestBodySize` set to 16 MiB to
  bound request bodies (the former 512 MiB export-upload allowance was removed with the
  official-export import — ADR 0017).
- A root-level `onError` maps every failure to one stable JSON envelope; a root `onRequest` applies
  the security gate to every request.

## Alternatives considered

1. **Hono.** Runs on Bun, but is a generic web framework (web-standard `Request`/`Response`) with a
   lighter typing story and no built-in path for whole-app type export to a client. Elysia's app
   type is the better Eden contract.
2. **Fastify / Express.** Node-first; would force an adapter and fight the Bun-native-first policy
   (ADR 0001).
3. **Raw `Bun.serve`.** Maximum control, but we would hand-roll routing, validation, and the error
   envelope that Elysia provides — overengineering for the gain.

## Consequences

- One framework idiom across the API; routes stay thin and delegate to application use cases (ADR
  0003).
- Elysia's codec quirks are documented where they bite: request-side enum filters use `t.Union` of
  literals because `t.UnionEnum` silently substitutes the first member for a missing key (see
  `schemas.ts`).
- The generated app type is a dependency of the dashboard package, so API type changes are caught at
  the dashboard's typecheck, not at runtime.

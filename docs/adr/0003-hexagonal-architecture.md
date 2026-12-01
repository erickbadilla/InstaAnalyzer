# ADR 0003: Hexagonal Architecture

- **Status:** accepted
- **Date:** 2026-11-14

## Context

The application has several swappable adapters (SQLite storage, the Playwright browser, a _future_
official Instagram API) and must stay testable without a database, a browser, or the network. The
spec mandates hexagonal architecture with framework-independent domain logic.

## Decision

The monorepo is split into packages with a strict dependency direction — **everything depends
inward; adapters depend outward only from the edge**:

| Package                | Role                                                                                            | Depends on                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `@instaanalyzer/domain`         | Entities, value objects, the operation state machine, invariants                                | `@instaanalyzer/shared`                                      |
| `@instaanalyzer/application`    | Use cases + **ports** (interfaces for repositories, browser, external management, unit of work) | `@instaanalyzer/domain`                                      |
| `@instaanalyzer/infrastructure` | Adapters: `bun:sqlite` repositories, Playwright browser, file/export parsers, session guard     | `@instaanalyzer/application` (implements its ports)          |
| `@instaanalyzer/api`            | HTTP adapter: Elysia routes, schemas, error mapping                                             | `@instaanalyzer/application`, `@instaanalyzer/infrastructure` (types) |
| `@instaanalyzer/cli`            | **Composition root**: the only place that wires concrete adapters to ports                      | all                                                 |
| `@instaanalyzer/dashboard`      | Presentation: React, Eden client                                                                | `@instaanalyzer/api` (the app _type_), `@instaanalyzer/domain`        |

- Use cases depend on **ports** (interfaces), never on adapters. The composition root injects real
  adapters at runtime; tests inject in-memory fakes or `:memory:` SQLite.
- Ports are structural TypeScript interfaces — no base classes, no DI container, no casts at the
  seams (an adapter `implements` the port and is passed where the port is expected).

## Alternatives considered

1. **Classic layered (controller → service → repository) in one package.** Rejected: the boundaries
   exist but nothing enforces them; the domain would drift toward the framework, and swapping the
   browser/storage adapters would mean touching service code.
2. **Clean Architecture with generators.** Rejected: the ceremony (interfaces per entity, mappers)
   buys nothing over structural typing in TypeScript.
3. **Single package, folder boundaries only.** Rejected: folder boundaries are conventions; package
   boundaries are enforced by the workspace dependency graph.

## Consequences

- The `RelationshipManagementPort` and `BrowserSessionPort` seams let a future official Instagram
  API (or a different browser engine) be added without touching use cases — a deliberate Phase 8
  requirement.
- Tests are hermetic by construction: every use case test needs only its ports, so the suite never
  requires a browser, network, or a live DB file.
- The cost is package indirection (imports spell out `@instaanalyzer/…` everywhere); that is the price of
  enforceable boundaries, and the spec pays it on purpose.

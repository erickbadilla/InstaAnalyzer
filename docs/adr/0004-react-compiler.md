# ADR 0004: React Compiler

- **Status:** accepted
- **Date:** 2026-11-14

## Context

The dashboard renders large, frequently re-rendered relationship lists (followers/following can
reach tens of thousands of rows). Hand-written memoization (`useMemo`/`useCallback`/`React.memo`) is
error-prone: miss a dependency, over-memoize a live value, or memoize at the wrong altitude and you
get either stale data or a performance regression. The spec requires React Compiler instead of
"unnecessary manual memoization."

## Decision

- **React 19 with the React Compiler** is enabled in the Vite build via `@vitejs/plugin-react`'s
  `reactCompilerPreset()`, run through `@rolldown/plugin-babel`. (The inline `babel` option was
  removed from `@vitejs/plugin-react` v6, so the preset is supplied by the Babel plugin — see
  feasibility §4.)
- Application components **do not use manual memoization** — no `useMemo`, `useCallback`, or
  `React.memo`. The compiler infers stable references and skips re-renders automatically.
- Where list performance matters, the work is done structurally instead: server-side paging +
  filtering in the API, and row-level virtualization with `@tanstack/react-virtual` in the UI.
- React Query (`@tanstack/react-query`) owns server state and refetching; the compiler owns render
  performance. The two are orthogonal.

## Alternatives considered

1. **Manual memoization everywhere.** Rejected by the spec, and it is the source of the classic
   stale-closure / over-memo bugs the compiler removes.
2. **No compiler, accept re-renders.** Rejected: with large virtualized lists, uncontrolled
   re-renders of row subtrees would be a real cost on modest hardware.
3. **Preact / another library.** Rejected: the spec names React 19; the compiler is the performance
   lever that makes the big lists acceptable.

## Consequences

- Developers write plain functional components; performance is a property of the build, not of
  individual components. This keeps the codebase readable and lets the compiler stay authoritative.
- The compiler runs in both `vite dev` and `vite build`, so behavior is identical in development and
  production.
- Code that is not compiler-friendly (impure render bodies, mutation of props/objects) can defeat
  the compiler or trip its checks — components are written pure, which is also just better React.
- The compiler is a build-time transform; it adds no runtime dependency and no client-side cost
  beyond the generated code.

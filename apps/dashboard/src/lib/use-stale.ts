import { useEffect, useState } from "react";

/** Whether a capture timestamp is older than the threshold (`Date.now()` is impure). */
function isStale(capturedMs: number, staleAfterMs: number): boolean {
  return !Number.isNaN(capturedMs) && Date.now() - capturedMs > staleAfterMs;
}

/**
 * Whether a captured-at timestamp is older than `staleAfterMs` (the freshness
 * signal behind the "data may be stale" banner, spec §11.4).
 *
 * The comparison needs `Date.now()`, which is impure. The React Compiler
 * refuses impure calls in `useMemo`, so the value is computed in a lazy
 * `useState` initializer (allowed — runs once per mount) and re-evaluated in
 * an effect timer (a callback, not the render). The result only flips when
 * the age crosses the threshold, so at most one re-render happens while the
 * screen is open.
 */
export function useStale(capturedAt: string | undefined, staleAfterMs: number): boolean {
  // `Date.parse` is deterministic (a function of its argument), so it may run
  // in render; only `Date.now()` is impure.
  const capturedMs = capturedAt !== undefined ? Date.parse(capturedAt) : NaN;

  const [stale, setStale] = useState(() => isStale(capturedMs, staleAfterMs));

  useEffect(() => {
    const id = setTimeout(() => setStale(isStale(capturedMs, staleAfterMs)), 0);
    return () => clearTimeout(id);
  }, [capturedMs, staleAfterMs]);

  return stale;
}

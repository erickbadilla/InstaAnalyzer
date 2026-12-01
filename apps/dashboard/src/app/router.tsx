import { useEffect, useState, type AnchorHTMLAttributes } from "react";

/**
 * Minimal hash router. The dashboard is served from a single local origin,
 * and hash routing keeps deep links (`#/operations/<id>`) working when the
 * Elysia server serves the SPA fallback — no server-side route table needed,
 * no extra dependency.
 */

function parseHash(): string {
  const raw = window.location.hash;
  const path = raw.startsWith("#") ? raw.slice(1) : raw;
  return path === "" ? "/" : path;
}

/** The current route path, e.g. `"/operations/01H9ZK4Q8V…"`. */
export function useRoute(): string {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const onChange = () => setRoute(parseHash());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function navigate(to: string): void {
  window.location.hash = to.startsWith("#") ? to : `#${to}`;
}

interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  to: string;
}

export function Link({ to, children, ...rest }: LinkProps) {
  return (
    <a {...rest} href={`#${to}`}>
      {children}
    </a>
  );
}

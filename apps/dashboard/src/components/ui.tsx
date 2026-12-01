import {
  useEffect,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { create } from "zustand";

import { useT } from "../lib/use-t";

/**
 * The shared UI kit: small, unstyled-by-framework primitives that map onto
 * the classes in styles.css. Deliberately small — the React Compiler handles
 * the memoization, the design system handles the looks.
 */

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

type ButtonVariant = "primary" | "danger" | "ghost" | "secondary";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  small?: boolean;
}

export function Button({
  variant = "secondary",
  small = false,
  className = "",
  type = "button",
  ...rest
}: ButtonProps) {
  const classes = [
    "btn",
    variant === "secondary" ? "" : `btn-${variant}`,
    small ? "btn-sm" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return <button {...rest} type={type} className={classes} />;
}

// ---------------------------------------------------------------------------
// Badge
// ---------------------------------------------------------------------------

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger" | "info" | "violet";

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

// ---------------------------------------------------------------------------
// Card / layout helpers
// ---------------------------------------------------------------------------

export function Card({
  title,
  actions,
  children,
  className = "",
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card ${className}`.trim()}>
      {(title !== undefined || actions !== undefined) && (
        <header>
          {title !== undefined && <h2 className="card-title">{title}</h2>}
          <div className="grow" />
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="row loading-row" role="status" aria-label={label ?? "Loading"}>
      <div className="spinner" />
      {label ? <span className="muted small">{label}</span> : null}
    </div>
  );
}

export function EmptyState({
  glyph = "◇",
  title,
  body,
  action,
}: {
  glyph?: string;
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="glyph">{glyph}</div>
      <strong>{title}</strong>
      {body ? (
        <p className="muted small" style={{ margin: 0, maxWidth: 420 }}>
          {body}
        </p>
      ) : null}
      {action}
    </div>
  );
}

/** A rendered error (from the API or a mutation) as an inline note. */
export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="stale" role="alert" style={{ borderColor: "var(--danger-dim)" }}>
      <span>{message}</span>
      {onRetry ? (
        <button className="btn btn-ghost btn-sm" onClick={onRetry}>
          ↻
        </button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Form primitives
// ---------------------------------------------------------------------------

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

export function Input({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={`input ${className}`.trim()} />;
}

export function Select({
  className = "",
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={`select ${className}`.trim()}>
      {children}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

export interface TabDef {
  id: string;
  label: string;
  count?: number;
}

export function Tabs({
  tabs,
  active,
  onChange,
}: {
  tabs: TabDef[];
  active: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          aria-selected={tab.id === active}
          className={tab.id === active ? "active" : ""}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
          {tab.count !== undefined ? <span className="count">{tab.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <header>
          <h3>{title}</h3>
          <div className="grow" />
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="body">{children}</div>
        {footer ? <footer>{footer}</footer> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------

export function Avatar({
  src,
  fallback,
  title,
}: {
  src?: string | null;
  fallback: string;
  title?: string;
}) {
  // Instagram profile picture URLs from data exports are frequently dead;
  // fall back to initials rather than rendering a broken image icon.
  // Track *which* src failed (not a boolean) so a new src renders again
  // without a reset effect — a boolean would need a synchronous setState.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (src !== null && src !== undefined && failedSrc !== src) {
    return (
      <img className="avatar" src={src} alt="" title={title} onError={() => setFailedSrc(src)} />
    );
  }
  return (
    <span className="avatar avatar-fallback" title={title}>
      {fallback}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

export function ProgressBar({ value, max, label }: { value: number; max: number; label?: string }) {
  const pct = max > 0 ? Math.round((value / max) * 100) : 0;
  return (
    <div
      className="progress"
      title={label}
      role="progressbar"
      aria-valuenow={value}
      aria-valuemax={max}
    >
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

/**
 * The prev/next/"page X of Y" row shared by the paged lists (movement,
 * relationships, operation details). `pages` is the total number of pages
 * (the caller computes it from the server's `total`); the buttons disable
 * themselves at the bounds.
 */
export function Pagination({
  page,
  pages,
  onPage,
}: {
  page: number;
  pages: number;
  onPage: (page: number) => void;
}) {
  const t = useT();
  return (
    <div className="row spread">
      <Button small variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        {t("common.previous")}
      </Button>
      <span className="faint small">{t("common.pageOf", { page, pages })}</span>
      <Button small variant="ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        {t("common.next")}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

interface ToastItem {
  id: number;
  tone: "success" | "danger" | "warning" | "info";
  message: string;
}

interface ToastState {
  toasts: ToastItem[];
  push(tone: ToastItem["tone"], message: string): void;
  dismiss(id: number): void;
}

let nextToastId = 1;

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (tone, message) => {
    const id = nextToastId++;
    set((state) => ({ toasts: [...state.toasts.slice(-3), { id, tone, message }] }));
    setTimeout(() => useToastStore.getState().dismiss(id), 6000);
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
}));

/** Imperative helper for use in mutation callbacks / handlers. */
export function toast(tone: ToastItem["tone"], message: string): void {
  useToastStore.getState().push(tone, message);
}

export function ToastHost() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`} role="status">
          <span>{t.message}</span>
          <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

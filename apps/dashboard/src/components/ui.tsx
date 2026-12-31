import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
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
  const t = useT();
  return (
    <div className="row loading-row" role="status" aria-label={label ?? t("common.loading")}>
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
  // Label ↔ control association (forms guide §2): the label gets a `for`
  // and the single control child gets the matching `id` (plus
  // `aria-describedby` when a hint exists). Composite children (e.g.
  // ProfilePicker) are passed through untouched — they bring their own
  // labelling.
  const id = useId();
  const hintId = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {isValidElement(children) ? (
        cloneElement(children as ReactElement<{ id?: string; "aria-describedby"?: string }>, {
          id,
          "aria-describedby": hint !== undefined ? hintId : undefined,
        })
      ) : (
        children
      )}
      {hint ? (
        <span className="hint" id={hintId}>
          {hint}
        </span>
      ) : null}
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

/** Stable id for a tab button — consumers wire `aria-labelledby` on their panels. */
export function tabId(idPrefix: string, id: string): string {
  return `${idPrefix}-tab-${id}`;
}

/**
 * ARIA tablist (tabs guide): roving tabindex + arrow-key navigation with
 * selection-follows-focus, an accessible name, and the selected tab kept in
 * view in the single-row scroller. No `aria-controls` — the guide says no
 * screen reader uses it. The consumer renders the matching `role="tabpanel"`
 * (labelled by the active tab's id via {@link tabId}) so focus and DOM
 * identity survive view switches.
 */
export function Tabs({
  tabs,
  active,
  onChange,
  label,
  idPrefix,
}: {
  tabs: TabDef[];
  active: string;
  onChange: (id: string) => void;
  label: string;
  idPrefix: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the selected tab visible when the tablist scrolls horizontally.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (typeof el?.scrollIntoView === "function") {
      // `container` is not in TS 5.9's ScrollIntoViewOptions lib type yet.
      el.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        container: "nearest",
      } as ScrollIntoViewOptions);
    }
  }, [active]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.findIndex((tab) => tab.id === active);
    if (index === -1) return;
    let next: number;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    const nextTab = tabs[next];
    if (nextTab === undefined) return;
    event.preventDefault();
    onChange(nextTab.id);
    // Selection follows focus (the guide's arrow-key pattern).
    listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div className="tabs" role="tablist" aria-label={label} ref={listRef} onKeyDown={onKeyDown}>
      {tabs.map((tab) => {
        const selected = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={tabId(idPrefix, tab.id)}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={selected ? "active" : ""}
            onClick={() => onChange(tab.id)}
          >
            {tab.label}
            {tab.count !== undefined ? <span className="count">{tab.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

// `closedby` (light-dismiss) is newer than Safari; feature-detect it and fall
// back to pointer-position checks (light-dismiss-a-dialog guide). The typeof
// guard covers environments without the constructor global (happy-dom) —
// they take the fallback path, same as Safari.
const supportsClosedBy =
  typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;

function isOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const r = dialog.getBoundingClientRect();
  return (
    event.clientX < r.left ||
    event.clientX > r.right ||
    event.clientY < r.top ||
    event.clientY > r.bottom
  );
}

/**
 * Light-dismiss fallback where `closedby` is unsupported (Safari, and
 * happy-dom in tests): a press AND release outside the dialog's box closes
 * it. The dialog's `close` event still drives the parent's onClose — one
 * sync path. Shared by the Modal and the assistant drawer.
 */
export function useDialogLightDismiss(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
): void {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null || !open || supportsClosedBy) return;
    let pressedOutside = false;
    const onDown = (event: PointerEvent) => {
      pressedOutside = isOutsideDialog(event, dialog);
    };
    const onUp = (event: PointerEvent) => {
      if (pressedOutside && isOutsideDialog(event, dialog)) dialog.close();
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [open, dialogRef]);
}

/**
 * Modal built on the native `<dialog>` (dialog guide): `showModal()` provides
 * focus containment, the inert background, the top layer, Esc, and focus
 * return for free — no manual trap / aria-modal / Esc code (the guide says
 * DON'T). The `close` event is the single sync path back to the parent: Esc,
 * the close button, and light-dismiss all funnel through it.
 */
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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const t = useT();
  // Latest-callback ref: the show effect must depend on `open` only —
  // parents pass inline `onClose` closures, and depending on it would
  // close/reopen the dialog on every parent re-render.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null || !open) return;
    dialog.setAttribute("closedby", "any"); // light-dismiss; set before showModal()
    dialog.showModal();
    const handleClose = () => onCloseRef.current();
    dialog.addEventListener("close", handleClose);
    // No dialog.close() in cleanup: React unmounts the element and the top
    // layer goes with it; closing here would fire a redundant close event.
    return () => dialog.removeEventListener("close", handleClose);
  }, [open]);

  // Light-dismiss fallback where `closedby` is unsupported (Safari, and
  // happy-dom in tests) — the shared hook; the `close` listener above still
  // drives onClose (one sync path).
  useDialogLightDismiss(dialogRef, open);

  if (!open) return null;
  return (
    <dialog ref={dialogRef} className="modal" aria-labelledby={titleId}>
      <header>
        <h1 id={titleId}>{title}</h1>
        <div className="grow" />
        <button className="icon-btn" onClick={onClose} aria-label={t("common.close")}>
          ✕
        </button>
      </header>
      <div className="body">{children}</div>
      {footer ? <footer>{footer}</footer> : null}
    </dialog>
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
  const t = useT();
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  return (
    <div className="toasts">
      {toasts.map((item) => (
        <div key={item.id} className={`toast toast-${item.tone}`} role="status">
          <span>{item.message}</span>
          <button
            className="icon-btn"
            onClick={() => dismiss(item.id)}
            aria-label={t("common.dismiss")}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

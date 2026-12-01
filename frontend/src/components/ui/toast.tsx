import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle, Check, Info, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Toasts: short notices in the bottom-right corner, newest at the bottom.
 *
 *   ┌─────────────────────────────────────────────┐
 *   │ ⓘ Deleted Cable HVAC #2           Undo   ✕ │
 *   │ ▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔                         │  ← countdown (optional)
 *   └─────────────────────────────────────────────┘
 *
 * `useToast().show({...})` returns an id; `dismiss(id)` takes it away. Each
 * toast is a live region of its own (`role="status"`, or `role="alert"` for
 * errors), so a screen reader announces it once when it appears. Several
 * stack; the oldest go first when more than {@link MAX_TOASTS} are showing.
 */

export type ToastTone = "neutral" | "success" | "error";

/** Why a toast went away — its `onClose` hears this. */
export type ToastCloseReason = "action" | "dismiss" | "timeout" | "replaced" | "unmount" | "programmatic";

export interface ToastOptions {
  /** Reuse an id to replace a toast that is already showing. */
  id?: string;
  message: string;
  /** A second line (may wrap). */
  detail?: string;
  tone?: ToastTone;
  action?: { label: string; onAction: () => void };
  /** Milliseconds before it goes by itself; 0 keeps it until dismissed. */
  duration?: number;
  /** Draws a bar that empties over this many milliseconds (an undo window). */
  countdownMs?: number;
  onClose?: (reason: ToastCloseReason) => void;
}

export interface ToastApi {
  show: (options: ToastOptions) => string;
  dismiss: (id: string) => void;
}

/** Shown at once; older ones close to make room. */
const MAX_TOASTS = 5;
const DEFAULT_DURATION = 5000;
const ERROR_DURATION = 9000;

interface LiveToast extends ToastOptions {
  id: string;
}

const ToastContext = createContext<ToastApi | null>(null);

let nextId = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<LiveToast[]>([]);
  const live = useRef(new Map<string, LiveToast>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const remove = useCallback((id: string, reason: ToastCloseReason) => {
    const toast = live.current.get(id);
    if (!toast) return;
    live.current.delete(id);
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setToasts((prev) => prev.filter((t) => t.id !== id));
    toast.onClose?.(reason);
  }, []);

  const show = useCallback(
    (options: ToastOptions) => {
      const id = options.id ?? `toast-${++nextId}`;
      if (live.current.has(id)) remove(id, "replaced");
      const toast: LiveToast = { ...options, id };
      live.current.set(id, toast);
      const duration = options.duration ?? (options.tone === "error" ? ERROR_DURATION : DEFAULT_DURATION);
      if (duration > 0) timers.current.set(id, setTimeout(() => remove(id, "timeout"), duration));
      setToasts((prev) => [...prev.filter((t) => t.id !== id), toast]);
      /* Too many at once: the oldest give way. */
      const ids = [...live.current.keys()];
      for (const old of ids.slice(0, Math.max(0, ids.length - MAX_TOASTS))) remove(old, "replaced");
      return id;
    },
    [remove],
  );

  const dismiss = useCallback((id: string) => remove(id, "programmatic"), [remove]);

  /* A provider that goes away takes its toasts with it; their owners hear "unmount". */
  useEffect(() => {
    const liveMap = live.current;
    const timerMap = timers.current;
    return () => {
      for (const timer of timerMap.values()) clearTimeout(timer);
      timerMap.clear();
      const closing = [...liveMap.values()];
      liveMap.clear();
      for (const toast of closing) toast.onClose?.("unmount");
    };
  }, []);

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <section
        aria-label="Notifications"
        className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(400px,calc(100vw-2rem))] flex-col items-stretch gap-2"
      >
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onClose={remove} />
        ))}
      </section>
    </ToastContext.Provider>
  );
}

function ToastCard({ toast, onClose }: { toast: LiveToast; onClose: (id: string, reason: ToastCloseReason) => void }) {
  const tone = toast.tone ?? "neutral";
  const Icon = tone === "error" ? AlertTriangle : tone === "success" ? Check : Info;
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      aria-live={tone === "error" ? "assertive" : "polite"}
      aria-atomic="true"
      className="ui-card pointer-events-auto relative flex min-w-0 items-start gap-2.5 overflow-hidden py-2.5 pl-3 pr-2 shadow-pop animate-fade-in"
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 h-4 w-4 shrink-0",
          tone === "error" ? "text-alert" : tone === "success" ? "text-good" : "text-ink-3",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-body text-ink" title={toast.message}>
          {toast.message}
        </span>
        {toast.detail && <span className="ui-help break-words">{toast.detail}</span>}
      </div>
      {toast.action && (
        <button
          type="button"
          className="ui-btn ui-btn-secondary ui-btn-sm"
          data-tip={
            toast.action.label === "Undo"
              ? "Keep what you just deleted. Nothing is removed until this message runs out."
              : undefined
          }
          onClick={() => {
            toast.action?.onAction();
            onClose(toast.id, "action");
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        className="ui-icon-btn h-7 w-7"
        aria-label="Dismiss"
        title="Dismiss"
        data-tip={
          toast.action?.label === "Undo"
            ? "Close this message now. The delete then goes ahead and can no longer be undone."
            : "Close this message now"
        }
        onClick={() => onClose(toast.id, "dismiss")}
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {toast.countdownMs ? <Countdown ms={toast.countdownMs} /> : null}
    </div>
  );
}

/** A hairline along the bottom edge that empties over `ms`. */
function Countdown({ ms }: { ms: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const animation = ref.current?.animate?.([{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }], {
      duration: ms,
      easing: "linear",
      fill: "forwards",
    });
    return () => animation?.cancel();
  }, [ms]);
  return <span ref={ref} aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-ink-3/60" />;
}

/** The toast API of the nearest provider, or null outside one. */
export function useOptionalToast(): ToastApi | null {
  return useContext(ToastContext);
}

/** The toast API. Outside a provider it does nothing, rather than throwing. */
export function useToast(): ToastApi {
  return useContext(ToastContext) ?? NO_TOASTS;
}

const NO_TOASTS: ToastApi = { show: () => "", dismiss: () => {} };

/**
 * Gives `children` a toast provider when nothing above already does, so a
 * screen that may be mounted inside or outside one always has somewhere to
 * show its notices.
 */
export function ToastBoundary({ children }: { children: ReactNode }) {
  const outer = useOptionalToast();
  return outer ? <>{children}</> : <ToastProvider>{children}</ToastProvider>;
}

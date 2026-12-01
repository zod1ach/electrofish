import { useCallback, useSyncExternalStore } from "react";
import { useToast } from "@/components/ui/toast";
import { del, isApiError } from "@/lib/http";
import { pendingDeletes, type PendingDeleteSpec, type SendOptions } from "@/lib/pending-deletes";

/**
 * Undoable deletes, wired to the toasts.
 *
 *   const remove = useUndoableDelete();
 *   remove({ key, name, hides, rank, send, onDone });
 *
 * The item disappears at once (lists filter through {@link usePendingHidden}),
 * a toast says "Deleted <name>" with Undo for the undo window, and the request
 * goes out when the window closes, when the toast is dismissed, when the
 * screen that offered Undo goes away, or when the page itself is closed
 * (`pagehide`, sent with `keepalive` so it outlives the page).
 */

let pageHideHooked = false;

function flushOnPageHide(): void {
  if (pageHideHooked || typeof window === "undefined") return;
  pageHideHooked = true;
  window.addEventListener("pagehide", () => {
    void pendingDeletes.flush({ keepalive: true });
  });
}

const subscribe = (listener: () => void) => pendingDeletes.subscribe(listener);
const snapshot = () => pendingDeletes.hidden();

/** Every key hidden by a delete that is still pending (see `lib/pending-deletes`). */
export function usePendingHidden(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "The request did not go through.";
}

export function useUndoableDelete(): (spec: PendingDeleteSpec) => void {
  const toast = useToast();
  return useCallback(
    (spec: PendingDeleteSpec) => {
      flushOnPageHide();
      const toastId = `delete:${spec.key}`;
      const scheduled = pendingDeletes.schedule({
        ...spec,
        onDone: () => {
          toast.dismiss(toastId);
          spec.onDone?.();
        },
        onFailed: (error) => {
          toast.dismiss(toastId);
          toast.show({
            tone: "error",
            message: `Could not delete ${spec.name}`,
            detail: `${errorText(error)} It is back where it was.`,
          });
          spec.onFailed?.(error);
        },
      });
      if (!scheduled) return;
      toast.show({
        id: toastId,
        message: `Deleted ${spec.name}`,
        action: { label: "Undo", onAction: () => pendingDeletes.undo(spec.key) },
        duration: 0,
        countdownMs: pendingDeletes.windowMs,
        onClose: (reason) => {
          /* Dismissed by hand, or its screen is gone: nobody can undo it any more. */
          if (reason === "dismiss" || reason === "unmount") {
            void pendingDeletes.send(spec.key, { keepalive: reason === "unmount" });
          }
        },
      });
    },
    [toast],
  );
}

/**
 * `DELETE path`, where finding the item already gone counts as done (a
 * parent's delete took it first). `keepalive` lets it outlive a closing page.
 */
export async function sendDelete(path: string, options: SendOptions): Promise<void> {
  try {
    await del<void>(path, options.keepalive ? { keepalive: true } : undefined);
  } catch (error) {
    if (isApiError(error) && error.status === 404) return;
    throw error;
  }
}

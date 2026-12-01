/**
 * Deletes that can be undone.
 *
 * A delete is not sent at once. The item is hidden straight away, a toast
 * offers Undo, and only when the undo window closes does the request go out.
 * Undo inside the window brings the item back without any request at all.
 * If the request fails, the item comes back and the caller hears why.
 *
 * Items are named by namespaced keys — `file:<id>`, `batch:<id>`,
 * `run:<id>`, `project:<id>` — and a delete hides every key it would remove
 * (a file hides its batch folders and their member files too), so the UI
 * filters its lists through {@link PendingDeletes.hidden}.
 *
 * Order. The backend removes a file's batch folders and their member files
 * itself (members, then folder, then file). When several deletes go out
 * together — the page is closing — they are sent lowest {@link DELETE_RANK}
 * first, so a batch folder deleted on its own goes before the file it hangs
 * off. With one undo window for everything, deletes made one after another
 * also expire in that order. A delete that finds its item already gone (a
 * 404, because a parent's delete took it) counts as done.
 *
 * Pure: no DOM, no React. Timers are injected so the tests drive the clock.
 */

/** How long Undo is offered. */
export const UNDO_WINDOW_MS = 10_000;

/** Send order when several deletes go out together: children before parents. */
export const DELETE_RANK = {
  run: 0,
  batch: 1,
  file: 2,
  project: 3,
} as const;

export interface SendOptions {
  /** The page is going away: the request must outlive it (`fetch` keepalive). */
  keepalive: boolean;
}

export interface PendingDeleteSpec {
  /** Unique per item, e.g. `file:<id>`. Scheduling a key twice is ignored. */
  key: string;
  /** What the user calls the item, for messages. */
  name: string;
  /** Keys hidden while the delete is pending: the item's own and those beneath it. */
  hides: readonly string[];
  /** See {@link DELETE_RANK}. */
  rank: number;
  /** Make the real request(s). */
  send: (options: SendOptions) => Promise<void>;
  /** The delete went through: drop the item from local state. */
  onDone?: () => void;
  /** The delete failed; the item is visible again. */
  onFailed?: (error: unknown) => void;
}

export interface DeleteTimers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const realTimers: DeleteTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

type Phase = "waiting" | "sending";

interface Entry {
  spec: PendingDeleteSpec;
  phase: Phase;
  timer: unknown;
}

const EMPTY: ReadonlySet<string> = new Set();

export class PendingDeletes {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private hiddenCache: ReadonlySet<string> = EMPTY;

  constructor(
    private readonly timers: DeleteTimers = realTimers,
    readonly windowMs: number = UNDO_WINDOW_MS,
  ) {}

  /** Hide the item and start its undo window. False when it is already pending. */
  schedule(spec: PendingDeleteSpec): boolean {
    if (this.entries.has(spec.key)) return false;
    const entry: Entry = { spec, phase: "waiting", timer: null };
    entry.timer = this.timers.set(() => void this.send(spec.key), this.windowMs);
    this.entries.set(spec.key, entry);
    this.changed();
    return true;
  }

  /** Bring the item back without a request. False when it is no longer waiting. */
  undo(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry || entry.phase !== "waiting") return false;
    this.timers.clear(entry.timer);
    this.entries.delete(key);
    this.changed();
    return true;
  }

  /**
   * Send one delete now instead of waiting for its window to close.
   * Resolves true when it went through, false when it failed or was not waiting.
   * The item stays hidden while the request is in flight.
   */
  async send(key: string, options: SendOptions = { keepalive: false }): Promise<boolean> {
    const entry = this.entries.get(key);
    if (!entry || entry.phase !== "waiting") return false;
    this.timers.clear(entry.timer);
    entry.phase = "sending";
    this.changed();
    try {
      await entry.spec.send(options);
    } catch (error) {
      this.entries.delete(key);
      this.changed();
      entry.spec.onFailed?.(error);
      return false;
    }
    entry.spec.onDone?.();
    this.entries.delete(key);
    this.changed();
    return true;
  }

  /**
   * Send every delete still waiting (or those `only` picks), lowest rank
   * first. Every request starts before this returns, which is what a page
   * that is closing needs.
   */
  flush(options: SendOptions = { keepalive: true }, only?: (key: string) => boolean): Promise<boolean[]> {
    const waiting = [...this.entries.values()]
      .filter((e) => e.phase === "waiting" && (!only || only(e.spec.key)))
      .sort((a, b) => a.spec.rank - b.spec.rank);
    return Promise.all(waiting.map((e) => this.send(e.spec.key, options)));
  }

  /** True while `key` is waiting or being sent. */
  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** True while `key` can still be undone. */
  isWaiting(key: string): boolean {
    return this.entries.get(key)?.phase === "waiting";
  }

  /** Every key hidden by a pending delete. Stable between changes, for React. */
  hidden(): ReadonlySet<string> {
    return this.hiddenCache;
  }

  /** Keys of the deletes still pending, oldest first. */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private changed(): void {
    const next = new Set<string>();
    for (const entry of this.entries.values()) {
      next.add(entry.spec.key);
      for (const key of entry.spec.hides) next.add(key);
    }
    this.hiddenCache = next.size ? next : EMPTY;
    for (const listener of [...this.listeners]) listener();
  }
}

/** Keys for {@link PendingDeleteSpec.hides}. */
export const deleteKey = {
  file: (id: string) => `file:${id}`,
  batch: (id: string) => `batch:${id}`,
  run: (id: string) => `run:${id}`,
  project: (id: string) => `project:${id}`,
};

/**
 * What a file's delete hides: the file, the batch folders made from it and
 * every member file of those folders — the same rows the backend removes.
 */
export function fileDeleteHides(
  fileId: string,
  batchFolders: ReadonlyArray<{ id: string; parent_file_id: string }>,
  files: ReadonlyArray<{ id: string; batch_folder_id?: string | null }>,
): string[] {
  const folders = batchFolders.filter((bf) => bf.parent_file_id === fileId).map((bf) => bf.id);
  const folderSet = new Set(folders);
  return [
    deleteKey.file(fileId),
    ...folders.map(deleteKey.batch),
    ...files.filter((f) => f.batch_folder_id && folderSet.has(f.batch_folder_id)).map((f) => deleteKey.file(f.id)),
  ];
}

/** What a batch folder's delete hides: the folder and its member files. */
export function batchDeleteHides(
  batchId: string,
  files: ReadonlyArray<{ id: string; batch_folder_id?: string | null }>,
): string[] {
  return [deleteKey.batch(batchId), ...files.filter((f) => f.batch_folder_id === batchId).map((f) => deleteKey.file(f.id))];
}

/** The one queue the whole app shares, so deletes survive moving between screens. */
export const pendingDeletes = new PendingDeletes();

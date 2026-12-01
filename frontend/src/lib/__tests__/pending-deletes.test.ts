import { describe, expect, it } from "vitest";
import {
  batchDeleteHides,
  DELETE_RANK,
  deleteKey,
  fileDeleteHides,
  PendingDeletes,
  type DeleteTimers,
  type PendingDeleteSpec,
  type SendOptions,
} from "../pending-deletes";

/** A clock the test moves by hand. */
function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timers: DeleteTimers = {
    set: (fn, ms) => {
      const id = nextId++;
      pending.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (handle) => {
      pending.delete(handle as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...pending.entries()].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at <= now) {
        pending.delete(id);
        t.fn();
      }
    }
  };
  return { timers, advance, count: () => pending.size };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function spec(key: string, overrides: Partial<PendingDeleteSpec> = {}) {
  const calls: SendOptions[] = [];
  const events: string[] = [];
  const s: PendingDeleteSpec = {
    key,
    name: key,
    hides: [key],
    rank: 0,
    send: async (options) => {
      calls.push(options);
      events.push(`send ${key}`);
    },
    onDone: () => events.push(`done ${key}`),
    onFailed: () => events.push(`failed ${key}`),
    ...overrides,
  };
  return { spec: s, calls, events };
}

describe("PendingDeletes", () => {
  it("hides the item at once and sends nothing until the window closes", async () => {
    const clock = fakeTimers();
    const queue = new PendingDeletes(clock.timers, 10_000);
    const { spec: s, calls, events } = spec("file:a", { hides: ["file:a", "batch:b"] });

    expect(queue.schedule(s)).toBe(true);
    expect(queue.hidden().has("file:a")).toBe(true);
    expect(queue.hidden().has("batch:b")).toBe(true);
    expect(calls).toHaveLength(0);

    clock.advance(9_999);
    expect(calls).toHaveLength(0);
    clock.advance(1);
    await flush();
    expect(calls).toEqual([{ keepalive: false }]);
    expect(events).toEqual(["send file:a", "done file:a"]);
    expect(queue.hidden().size).toBe(0);
    expect(queue.has("file:a")).toBe(false);
  });

  it("undo restores the item without any request", async () => {
    const clock = fakeTimers();
    const queue = new PendingDeletes(clock.timers, 10_000);
    const { spec: s, calls, events } = spec("run:1");
    queue.schedule(s);

    expect(queue.undo("run:1")).toBe(true);
    expect(queue.hidden().size).toBe(0);
    expect(clock.count()).toBe(0);
    clock.advance(20_000);
    await flush();
    expect(calls).toHaveLength(0);
    expect(events).toHaveLength(0);
    expect(queue.undo("run:1")).toBe(false);
  });

  it("a failed delete brings the item back and reports the error", async () => {
    const clock = fakeTimers();
    const queue = new PendingDeletes(clock.timers, 10_000);
    let failure: unknown = null;
    queue.schedule({
      key: "batch:x",
      name: "Sweep",
      hides: ["batch:x", "file:m1"],
      rank: DELETE_RANK.batch,
      send: async () => {
        throw new Error("Batch not found");
      },
      onDone: () => {
        throw new Error("must not be called");
      },
      onFailed: (error) => {
        failure = error;
      },
    });
    clock.advance(10_000);
    await flush();
    expect((failure as Error).message).toBe("Batch not found");
    expect(queue.hidden().size).toBe(0);
    expect(queue.keys()).toEqual([]);
  });

  it("keeps the item hidden while its request is in flight, and it can no longer be undone", async () => {
    const queue = new PendingDeletes(fakeTimers().timers, 10_000);
    let release: () => void = () => {};
    queue.schedule({
      key: "run:2",
      name: "Run",
      hides: ["run:2"],
      rank: 0,
      send: () => new Promise<void>((resolve) => (release = resolve)),
    });
    const sent = queue.send("run:2");
    expect(queue.hidden().has("run:2")).toBe(true);
    expect(queue.isWaiting("run:2")).toBe(false);
    expect(queue.undo("run:2")).toBe(false);
    release();
    expect(await sent).toBe(true);
    expect(queue.hidden().has("run:2")).toBe(false);
  });

  it("ignores scheduling the same item twice", () => {
    const queue = new PendingDeletes(fakeTimers().timers);
    expect(queue.schedule(spec("file:a").spec)).toBe(true);
    expect(queue.schedule(spec("file:a").spec)).toBe(false);
    expect(queue.keys()).toEqual(["file:a"]);
  });

  it("flush sends everything still waiting, children before parents, with keepalive", async () => {
    const clock = fakeTimers();
    const queue = new PendingDeletes(clock.timers, 10_000);
    const order: string[] = [];
    const make = (key: string, rank: number) =>
      queue.schedule({
        key,
        name: key,
        hides: [key],
        rank,
        send: async (options) => {
          order.push(`${key}${options.keepalive ? " keepalive" : ""}`);
        },
      });
    make("project:p", DELETE_RANK.project);
    make("file:f", DELETE_RANK.file);
    make("run:r", DELETE_RANK.run);
    make("batch:b", DELETE_RANK.batch);

    // The request starts before flush() returns — a closing page cannot wait.
    void queue.flush({ keepalive: true });
    expect(order).toEqual(["run:r keepalive", "batch:b keepalive", "file:f keepalive", "project:p keepalive"]);
    await flush();
    expect(queue.keys()).toEqual([]);
    expect(clock.count()).toBe(0);
  });

  it("flush can be limited to some keys", async () => {
    const queue = new PendingDeletes(fakeTimers().timers);
    const a = spec("run:a");
    const b = spec("run:b");
    queue.schedule(a.spec);
    queue.schedule(b.spec);
    await queue.flush({ keepalive: false }, (key) => key === "run:b");
    expect(a.calls).toHaveLength(0);
    expect(b.calls).toHaveLength(1);
    expect(queue.keys()).toEqual(["run:a"]);
  });

  it("tells subscribers about every change and keeps hidden() stable in between", () => {
    const queue = new PendingDeletes(fakeTimers().timers);
    let changes = 0;
    const stop = queue.subscribe(() => (changes += 1));
    const before = queue.hidden();
    expect(queue.hidden()).toBe(before);
    queue.schedule(spec("file:a").spec);
    const during = queue.hidden();
    expect(during).not.toBe(before);
    expect(queue.hidden()).toBe(during);
    queue.undo("file:a");
    expect(changes).toBe(2);
    stop();
    queue.schedule(spec("file:b").spec);
    expect(changes).toBe(2);
  });
});

describe("what a delete hides", () => {
  const folders = [
    { id: "b1", parent_file_id: "f1" },
    { id: "b2", parent_file_id: "f1" },
    { id: "b3", parent_file_id: "f2" },
  ];
  const files = [
    { id: "f1" },
    { id: "f2" },
    { id: "m1", batch_folder_id: "b1" },
    { id: "m2", batch_folder_id: "b2" },
    { id: "m3", batch_folder_id: "b3" },
  ];

  it("a file takes its batch folders and their member files with it", () => {
    expect(fileDeleteHides("f1", folders, files).sort()).toEqual(
      ["file:f1", "batch:b1", "batch:b2", "file:m1", "file:m2"].sort(),
    );
  });

  it("a batch folder takes its member files", () => {
    expect(batchDeleteHides("b3", files)).toEqual(["batch:b3", "file:m3"]);
  });

  it("keys are namespaced so ids of different kinds never collide", () => {
    expect(new Set([deleteKey.file("1"), deleteKey.batch("1"), deleteKey.run("1"), deleteKey.project("1")]).size).toBe(4);
  });
});

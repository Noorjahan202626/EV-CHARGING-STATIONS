/**
 * Fair, process-local synchronization primitives. PostgreSQL locks remain the
 * cross-process authority for persisted reservation and queue state.
 */
export class LockTimeoutError extends Error {
  constructor(resource) {
    super(`Timed out waiting for OS lock: ${resource}`);
    this.name = "LockTimeoutError";
    this.code = "OS_LOCK_TIMEOUT";
  }
}

function validateTimeout(timeoutMs) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 60_000) {
    throw new TypeError("Lock timeout must be an integer between 0 and 60000 milliseconds.");
  }
}

function removeWaiter(waiters, waiter) {
  const index = waiters.indexOf(waiter);
  if (index >= 0) waiters.splice(index, 1);
}

export class Mutex {
  #locked = false;
  #waiters = [];
  #name;

  constructor(name = "mutex") { this.#name = name; }

  async acquire(timeoutMs = 0) {
    validateTimeout(timeoutMs);
    if (!this.#locked) {
      this.#locked = true;
      return this.#makeRelease();
    }

    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, active: true, timer: null };
      if (timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          if (!waiter.active) return;
          waiter.active = false;
          removeWaiter(this.#waiters, waiter);
          reject(new LockTimeoutError(this.#name));
        }, timeoutMs);
        waiter.timer.unref?.();
      }
      this.#waiters.push(waiter);
    });
  }

  #makeRelease() {
    let released = false;
    return () => {
      if (released) throw new Error("Mutex release called more than once.");
      released = true;
      while (this.#waiters.length) {
        const next = this.#waiters.shift();
        if (!next.active) continue;
        next.active = false;
        if (next.timer) clearTimeout(next.timer);
        next.resolve(this.#makeRelease());
        return;
      }
      this.#locked = false;
    };
  }

  async runExclusive(operation, timeoutMs = 0) {
    const release = await this.acquire(timeoutMs);
    try { return await operation(); }
    finally { release(); }
  }

  get locked() { return this.#locked; }
  get waiting() { return this.#waiters.filter((waiter) => waiter.active).length; }
}

export class Semaphore {
  #permits;
  #capacity;
  #waiters = [];
  #name;

  constructor(permits, name = "semaphore") {
    if (!Number.isInteger(permits) || permits < 1) {
      throw new TypeError("Semaphore permits must be a positive integer.");
    }
    this.#permits = permits;
    this.#capacity = permits;
    this.#name = name;
  }

  async acquire(timeoutMs = 0) {
    validateTimeout(timeoutMs);
    if (this.#permits > 0) {
      this.#permits -= 1;
      return this.#makeRelease();
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, active: true, timer: null };
      if (timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          if (!waiter.active) return;
          waiter.active = false;
          removeWaiter(this.#waiters, waiter);
          reject(new LockTimeoutError(this.#name));
        }, timeoutMs);
        waiter.timer.unref?.();
      }
      this.#waiters.push(waiter);
    });
  }

  #makeRelease() {
    let released = false;
    return () => {
      if (released) throw new Error("Semaphore permit released more than once.");
      released = true;
      while (this.#waiters.length) {
        const next = this.#waiters.shift();
        if (!next.active) continue;
        next.active = false;
        if (next.timer) clearTimeout(next.timer);
        next.resolve(this.#makeRelease());
        return;
      }
      this.#permits = Math.min(this.#capacity, this.#permits + 1);
    };
  }

  async runExclusive(operation, timeoutMs = 0) {
    const release = await this.acquire(timeoutMs);
    try { return await operation(); }
    finally { release(); }
  }

  snapshot() {
    return { capacity: this.#capacity, available: this.#permits, waiting: this.#waiters.filter((waiter) => waiter.active).length };
  }
}

class KeyedPrimitive {
  #entries = new Map();
  #factory;

  constructor(factory) { this.#factory = factory; }

  async acquire(key, timeoutMs = 0) {
    const normalizedKey = String(key ?? "");
    if (!normalizedKey) throw new TypeError("A non-empty synchronization key is required.");
    let entry = this.#entries.get(normalizedKey);
    if (!entry) {
      entry = { primitive: this.#factory(normalizedKey), users: 0 };
      this.#entries.set(normalizedKey, entry);
    }
    entry.users += 1;
    try {
      const releasePrimitive = await entry.primitive.acquire(timeoutMs);
      let released = false;
      return () => {
        if (released) throw new Error("Keyed synchronization permit released more than once.");
        released = true;
        try { releasePrimitive(); }
        finally { this.#removeUser(normalizedKey, entry); }
      };
    } catch (error) {
      this.#removeUser(normalizedKey, entry);
      throw error;
    }
  }

  async runExclusive(key, operation, timeoutMs = 0) {
    const release = await this.acquire(key, timeoutMs);
    try { return await operation(); }
    finally { release(); }
  }

  #removeUser(key, entry) {
    entry.users -= 1;
    if (entry.users === 0) this.#entries.delete(key);
  }

  get keyCount() { return this.#entries.size; }
  snapshots() {
    return [...this.#entries.entries()].map(([key, entry]) => ({ key, users: entry.users, ...entry.primitive.snapshot() }));
  }
}

export class KeyedMutex extends KeyedPrimitive {
  constructor() { super((key) => new Mutex(`mutex:${key}`)); }
}

/** One FIFO permit pool per station, used while a queue mutation is in flight. */
export class KeyedSemaphore extends KeyedPrimitive {
  #permits;
  constructor(permitsPerKey = 1) {
    super((key) => new Semaphore(permitsPerKey, `station-queue:${key}`));
    this.#permits = permitsPerKey;
  }
  get capacityPerStation() { return this.#permits; }
}

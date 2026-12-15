import os from "node:os";
import { Worker } from "node:worker_threads";

export class WorkerPool {
  #workers = new Set();
  #queue = [];
  #nextId = 1;
  #closed = false;
  #completed = 0;
  #failed = 0;
  #cancelled = 0;
  #maxQueue;

  #workerFactory;

  constructor({ size = Math.max(1, Math.min(4, (os.availableParallelism?.() ?? os.cpus().length) - 1)), maxQueue = 32, workerFactory } = {}) {
    if (!Number.isInteger(size) || size < 1 || size > 16) throw new TypeError("Worker count must be an integer between 1 and 16.");
    if (!Number.isInteger(maxQueue) || maxQueue < 1 || maxQueue > 10_000) throw new TypeError("Worker queue capacity must be an integer between 1 and 10000.");
    this.size = size;
    this.#maxQueue = maxQueue;
    this.#workerFactory = workerFactory ?? (() => new Worker(new URL("./worker.js", import.meta.url)));
    for (let index = 0; index < size; index += 1) this.#spawnWorker();
  }

  #spawnWorker() {
    if (this.#closed) return;
    const state = { worker: this.#workerFactory(), current: null, failed: false };
    this.#workers.add(state);
    state.worker.on("message", (message) => {
      if (!state.current || message.id !== state.current.id) return;
      const task = state.current;
      state.current = null;
      if (message.ok) {
        this.#completed += 1;
        task.resolve(message.result);
      } else {
        this.#failed += 1;
        task.reject(new Error(message.error || "Worker task failed."));
      }
      this.#pump();
    });
    state.worker.on("error", (error) => this.#retireWorker(state, error));
    state.worker.on("exit", (code) => {
      if (!this.#closed) this.#retireWorker(state, new Error(`Worker exited unexpectedly with code ${code}.`));
      else this.#workers.delete(state);
    });
  }

  #retireWorker(state, error) {
    if (state.failed) return;
    state.failed = true;
    this.#workers.delete(state);
    if (state.current) {
      this.#failed += 1;
      state.current.reject(error);
      state.current = null;
    }
    if (!this.#closed) {
      state.worker.terminate().finally(() => {
        this.#spawnWorker();
        this.#pump();
      });
    }
  }

  run({ workUnits, seed = 1 }) {
    if (this.#closed) return Promise.reject(new Error("OS worker pool is closed."));
    if (!Number.isInteger(workUnits) || workUnits < 1 || workUnits > 1_000_000) {
      return Promise.reject(new TypeError("workUnits must be an integer between 1 and 1000000."));
    }
    if (this.#queue.length >= this.#maxQueue) return Promise.reject(new Error("OS worker queue is full."));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#queue.push({ id, workUnits, seed: Number(seed) >>> 0, resolve, reject });
      this.#pump();
    });
  }

  #pump() {
    if (this.#closed) return;
    for (const state of this.#workers) {
      if (state.failed || state.current || !this.#queue.length) continue;
      state.current = this.#queue.shift();
      try {
        state.worker.postMessage({ id: state.current.id, workUnits: state.current.workUnits, seed: state.current.seed });
      } catch (error) {
        this.#retireWorker(state, error);
      }
    }
  }

  snapshot() {
    return {
      workerThreads: this.#workers.size,
      configuredWorkers: this.size,
      busyWorkers: [...this.#workers].filter((worker) => Boolean(worker.current)).length,
      queuedJobs: this.#queue.length,
      completedJobs: this.#completed,
      failedJobs: this.#failed,
      cancelledJobs: this.#cancelled,
      queueCapacity: this.#maxQueue,
    };
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    const shutdownError = new Error("OS worker pool is shutting down.");
    for (const task of this.#queue.splice(0)) {
      this.#cancelled += 1;
      task.reject(shutdownError);
    }
    for (const state of this.#workers) {
      if (state.current) {
        this.#cancelled += 1;
        state.current.reject(shutdownError);
        state.current = null;
      }
    }
    await Promise.all([...this.#workers].map(({ worker }) => worker.terminate()));
    this.#workers.clear();
  }
}

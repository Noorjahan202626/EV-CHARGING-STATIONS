import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import express from "express";
import jwt from "jsonwebtoken";
import { scheduleProcesses } from "../os-engine/scheduler.js";
import { analyzeResourceSafety } from "../os-engine/resourceManager.js";
import { KeyedMutex, KeyedSemaphore, Mutex, Semaphore } from "../os-engine/synchronization.js";
import { WorkerPool } from "../os-engine/workerPool.js";
import { createOsEngineRouter } from "../os-engine/apiRouter.js";
import { respondToConcurrencyError, setPostgresLockTimeout } from "../os-engine/transactionPolicy.js";

const testSecret = "os-engine-unit-test-secret-only";
let server;
let baseUrl;

before(async () => {
  process.env.JWT_SECRET_KEY = testSecret;
  const app = express();
  app.use(express.json());
  app.locals.osEngine = {
    status: () => ({ ready: true, simulationsStarted: 0, jobsCompleted: 0 }),
    simulate: (input) => {
      if (input.forceQueueFull) throw new Error("OS worker queue is full.");
      return scheduleProcesses(input);
    },
  };
  app.use(createOsEngineRouter({ pool: { query: async () => ({ rowCount: 0, rows: [] }) } }));
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

function auth(role) {
  return { Authorization: `Bearer ${jwt.sign({ userId: 19, role }, testSecret)}` };
}

test("FCFS preserves ties, inserts idle gaps, and reports metrics", () => {
  const result = scheduleProcesses({ algorithm: "FCFS", jobs: [
    { pid: "A", arrivalTime: 2, burstTime: 3 },
    { pid: "B", arrivalTime: 2, burstTime: 2 },
    { pid: "C", arrivalTime: 9, burstTime: 1 },
  ] });
  assert.deepEqual(result.segments, [
    { pid: "IDLE", start: 0, end: 2 }, { pid: "A", start: 2, end: 5 },
    { pid: "B", start: 5, end: 7 }, { pid: "IDLE", start: 7, end: 9 }, { pid: "C", start: 9, end: 10 },
  ]);
  assert.deepEqual(result.processes[1], { pid: "B", arrivalTime: 2, burstTime: 2, priority: 0, firstStart: 5, completionTime: 7, turnaroundTime: 5, waitingTime: 3, responseTime: 3 });
  assert.equal(result.makespan, 10);
  assert.equal(result.cpuUtilization, 60);
});

test("SJF and priority use stable arrival/order tie breaks", () => {
  const jobs = [
    { pid: "A", arrivalTime: 0, burstTime: 4, priority: 2 },
    { pid: "B", arrivalTime: 0, burstTime: 2, priority: 1 },
    { pid: "C", arrivalTime: 0, burstTime: 2, priority: 1 },
  ];
  assert.deepEqual(scheduleProcesses({ algorithm: "SJF", jobs }).segments.map((part) => part.pid), ["B", "C", "A"]);
  assert.deepEqual(scheduleProcesses({ algorithm: "PRIORITY", jobs }).segments.map((part) => part.pid), ["B", "C", "A"]);
  assert.equal(scheduleProcesses({ algorithm: "SJF", jobs }).averageResponseTime, 2);
});

test("round robin honors arrivals, quantum, and response/wait metrics", () => {
  const result = scheduleProcesses({ algorithm: "ROUND_ROBIN", quantum: 2, jobs: [
    { pid: "A", arrivalTime: 0, burstTime: 5 },
    { pid: "B", arrivalTime: 2, burstTime: 2 },
  ] });
  assert.deepEqual(result.segments.map(({ pid, start, end }) => [pid, start, end]), [["A", 0, 2], ["B", 2, 4], ["A", 4, 6], ["A", 6, 7]]);
  assert.deepEqual(result.processes.map(({ waitingTime, responseTime, turnaroundTime }) => [waitingTime, responseTime, turnaroundTime]), [[2, 0, 7], [0, 0, 2]]);
  assert.throws(() => scheduleProcesses({ algorithm: "ROUND_ROBIN", quantum: 0, jobs: [{ burstTime: 1 }] }), /quantum/i);
  assert.throws(() => scheduleProcesses({ algorithm: "WHAT", jobs: [{ burstTime: 1 }] }), /Unsupported/);
});

test("Banker's algorithm identifies safe and unsafe states and recommends deadlock recovery", () => {
  const safe = analyzeResourceSafety({
    resourceNames: ["A", "B", "C"], available: [3, 3, 2],
    allocation: [[0, 1, 0], [2, 0, 0], [3, 0, 2], [2, 1, 1], [0, 0, 2]],
    maximum: [[7, 5, 3], [3, 2, 2], [9, 0, 2], [2, 2, 2], [4, 3, 3]],
  });
  assert.equal(safe.safe, true);
  assert.deepEqual(safe.safeSequence, ["P2", "P4", "P5", "P1", "P3"]);
  assert.deepEqual(safe.deadlockedProcesses, []);

  const unsafeNoDeadlock = analyzeResourceSafety({ resourceNames: ["A"], available: [0], allocation: [[1], [1]], maximum: [[2], [2]], requests: [[0], [0]] });
  assert.equal(unsafeNoDeadlock.safe, false);
  assert.deepEqual(unsafeNoDeadlock.deadlockedProcesses, []);
  assert.equal(unsafeNoDeadlock.recoveryRecommendation, null);

  const deadlock = analyzeResourceSafety({
    resourceNames: ["A", "B"], available: [0, 0], allocation: [[1, 0], [0, 1]],
    maximum: [[1, 1], [1, 1]], requests: [[0, 1], [1, 0]],
  });
  assert.equal(deadlock.safe, false);
  assert.deepEqual(deadlock.deadlockedProcesses, ["P1", "P2"]);
  assert.equal(deadlock.recoveryRecommendation.victimProcess, "P2");
  assert.equal(deadlock.recoveryRecommendation.deadlockCleared, true);
});

test("mutex is FIFO, timed out waiters do not block, and releases are single-use", async () => {
  const mutex = new Mutex("test");
  const first = await mutex.acquire();
  const order = [];
  const secondPromise = mutex.acquire().then((release) => { order.push(2); return release; });
  const thirdPromise = mutex.acquire().then((release) => { order.push(3); return release; });
  await assert.rejects(mutex.acquire(10), { code: "OS_LOCK_TIMEOUT" });
  first();
  const second = await secondPromise;
  assert.deepEqual(order, [2]);
  second();
  const third = await thirdPromise;
  assert.deepEqual(order, [2, 3]);
  third();
  assert.equal(mutex.locked, false);
  assert.throws(() => third(), /more than once/);
});

test("semaphore enforces capacity, FIFO handoff, timeout and permit restoration", async () => {
  const semaphore = new Semaphore(2, "test-semaphore");
  const releaseA = await semaphore.acquire();
  const releaseB = await semaphore.acquire();
  const order = [];
  const thirdPromise = semaphore.acquire().then((release) => { order.push(3); return release; });
  await assert.rejects(semaphore.acquire(10), { code: "OS_LOCK_TIMEOUT" });
  releaseA();
  const releaseC = await thirdPromise;
  assert.deepEqual(order, [3]);
  releaseB();
  releaseC();
  assert.deepEqual(semaphore.snapshot(), { capacity: 2, available: 2, waiting: 0 });
});

test("keyed mutexes and per-key semaphores isolate resources and release key entries", async () => {
  const mutexes = new KeyedMutex();
  const lockA = await mutexes.acquire("charger-a");
  const lockB = await mutexes.acquire("charger-b");
  assert.equal(mutexes.keyCount, 2);
  lockA(); lockB();
  assert.equal(mutexes.keyCount, 0);

  const semaphores = new KeyedSemaphore(1);
  const permitA = await semaphores.acquire("station-a");
  const permitB = await semaphores.acquire("station-b");
  assert.equal(semaphores.keyCount, 2);
  permitA(); permitB();
  assert.equal(semaphores.keyCount, 0);
});

class FakeWorker extends EventEmitter {
  constructor(onPost) { super(); this.onPost = onPost; }
  postMessage(message) { this.onPost(message, this); }
  terminate() { queueMicrotask(() => this.emit("exit", 1)); return Promise.resolve(1); }
}

test("worker pool runs real worker-thread tasks and enforces queue limits", async () => {
  const pool = new WorkerPool({ size: 1, maxQueue: 1 });
  try {
    const first = pool.run({ workUnits: 1000, seed: 7 });
    const second = pool.run({ workUnits: 1000, seed: 8 });
    await assert.rejects(pool.run({ workUnits: 1000 }), /queue is full/i);
    assert.equal((await first).processedUnits, 1000);
    assert.equal((await second).processedUnits, 1000);
  } finally { await pool.close(); }
});

test("worker failure rejects current work, respawns a worker, and shutdown rejects pending jobs", async () => {
  let spawned = 0;
  const pool = new WorkerPool({ size: 1, maxQueue: 2, workerFactory: () => {
    spawned += 1;
    return new FakeWorker((message, worker) => {
      if (spawned === 1) queueMicrotask(() => worker.emit("error", new Error("fixture crash")));
      else queueMicrotask(() => worker.emit("message", { id: message.id, ok: true, result: { checksum: 9, processedUnits: message.workUnits } }));
    });
  } });
  await assert.rejects(pool.run({ workUnits: 5 }), /fixture crash/);
  for (let i = 0; i < 30 && spawned < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await pool.run({ workUnits: 7 })).processedUnits, 7);
  await pool.close();
  await assert.rejects(pool.run({ workUnits: 1 }), /closed/);

  const held = new WorkerPool({ size: 1, maxQueue: 2, workerFactory: () => new FakeWorker(() => {}) });
  const active = assert.rejects(held.run({ workUnits: 1 }), /shutting down/);
  const queued = assert.rejects(held.run({ workUnits: 2 }), /shutting down/);
  await held.close();
  await Promise.all([active, queued]);
  assert.equal(held.snapshot().cancelledJobs, 2);
});

test("OS Engine API protects roles, validates input, and allows operator and admin", async () => {
  const userStatus = await fetch(`${baseUrl}/api/os-engine/status`, { headers: auth("USER") });
  assert.equal(userStatus.status, 403);
  assert.equal((await fetch(`${baseUrl}/api/os-engine/status`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/os-engine/status`, { headers: auth("OPERATOR") })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/os-engine/status`, { headers: auth("ADMIN") })).status, 200);

  const invalid = await fetch(`${baseUrl}/api/os-engine/simulate`, {
    method: "POST", headers: { ...auth("OPERATOR"), "Content-Type": "application/json" },
    body: JSON.stringify({ algorithm: "NOPE", jobs: [] }),
  });
  assert.equal(invalid.status, 400);
  const queueFull = await fetch(`${baseUrl}/api/os-engine/simulate`, {
    method: "POST", headers: { ...auth("ADMIN"), "Content-Type": "application/json" },
    body: JSON.stringify({ forceQueueFull: true }),
  });
  assert.equal(queueFull.status, 503);
  assert.equal(queueFull.headers.get("retry-after"), "1");
  assert.equal((await queueFull.json()).code, "WORKER_QUEUE_FULL");
  const valid = await fetch(`${baseUrl}/api/os-engine/simulate`, {
    method: "POST", headers: { ...auth("OPERATOR"), "Content-Type": "application/json" },
    body: JSON.stringify({ algorithm: "FCFS", jobs: [{ pid: "P1", burstTime: 1 }] }),
  });
  assert.equal(valid.status, 200);
  assert.equal((await valid.json()).result.processes[0].completionTime, 1);

  const noStation = await fetch(`${baseUrl}/api/os-engine/queue-preview`, { headers: auth("ADMIN") });
  assert.equal(noStation.status, 400);
});

test("concurrency policy returns retryable timeout/deadlock responses and local PostgreSQL timeout", async () => {
  const responseFor = () => ({ statusCode: null, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[key] = value; return this; },
    json(body) { this.body = body; return this; },
  });
  const timeout = responseFor();
  respondToConcurrencyError(timeout, { code: "55P03" }, "Reservation");
  assert.equal(timeout.statusCode, 409);
  assert.equal(timeout.body.code, "LOCK_TIMEOUT");
  const deadlock = responseFor();
  respondToConcurrencyError(deadlock, { code: "40P01" }, "Queue");
  assert.equal(deadlock.statusCode, 503);
  assert.equal(deadlock.headers["Retry-After"], "1");
  assert.equal(deadlock.body.code, "RETRYABLE_DEADLOCK");

  let statement;
  await setPostgresLockTimeout({ query: async (...args) => { statement = args; } }, 250);
  assert.equal(statement[0], "SELECT set_config('lock_timeout', $1, true)");
  assert.deepEqual(statement[1], ["250ms"]);
});

import { KeyedMutex, KeyedSemaphore, Mutex, Semaphore } from "./synchronization.js";
import { scheduleProcesses, schedulingAlgorithms } from "./scheduler.js";
import { analyzeResourceSafety } from "./resourceManager.js";
import { WorkerPool } from "./workerPool.js";
import { getLockTimeoutMs } from "./transactionPolicy.js";

export function createOsEngine(options = {}) {
  const pool = new WorkerPool(options);
  const executionSlots = new Semaphore(pool.size);
  const stateMutex = new Mutex();
  const chargerLocks = new KeyedMutex();
  const stationQueueSemaphores = new KeyedSemaphore(1);
  let simulationsStarted = 0;
  let jobsCompleted = 0;

  return {
    algorithms: schedulingAlgorithms,
    status() {
      return {
        ready: true,
        model: "single-host OS resource and CPU scheduling simulator",
        lockTimeoutMs: getLockTimeoutMs(),
        schedulingAlgorithms,
        synchronization: ["FIFO mutex", "counting semaphore"],
        resources: ["worker threads", "charger bays", "worker slots"],
        workers: pool.snapshot(),
        semaphore: executionSlots.snapshot(),
        mutex: { locked: stateMutex.locked, waiting: stateMutex.waiting },
        keyedChargerLocks: { activeKeys: chargerLocks.keyCount },
        stationQueueSemaphores: { capacityPerStation: stationQueueSemaphores.capacityPerStation, activeStations: stationQueueSemaphores.keyCount },
        simulationsStarted,
        jobsCompleted,
      };
    },
    async simulate(input) {
      const schedule = scheduleProcesses(input);
      const resourceAnalysis = input.resourceModel ? analyzeResourceSafety(input.resourceModel) : null;
      await stateMutex.runExclusive(() => { simulationsStarted += 1; });
      const results = await Promise.all(schedule.processes.map(async (process) => {
        const job = input.jobs.find((candidate, index) => String(candidate.pid ?? `P${index + 1}`) === process.pid);
        const seed = [...process.pid].reduce((sum, char) => Math.imul(sum ^ char.charCodeAt(0), 16_777_619) >>> 0, 2_166_136_261);
        const result = await executionSlots.runExclusive(() => pool.run({ workUnits: Number(job.workUnits ?? 100_000), seed }));
        await stateMutex.runExclusive(() => { jobsCompleted += 1; });
        return { pid: process.pid, ...result };
      }));
      return { ...schedule, workerResults: results, resourceAnalysis };
    },
    acquireCharger(chargerId, timeoutMs) {
      return chargerLocks.acquire(chargerId, timeoutMs);
    },
    acquireStationQueuePermit(stationId, timeoutMs) {
      return stationQueueSemaphores.acquire(stationId, timeoutMs);
    },
    close() { return pool.close(); },
  };
}

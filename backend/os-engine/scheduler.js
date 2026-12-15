const ALGORITHMS = new Set(["FCFS", "SJF", "PRIORITY", "ROUND_ROBIN"]);

function validateJobs(jobs) {
  if (!Array.isArray(jobs) || jobs.length < 1 || jobs.length > 12) {
    throw new TypeError("Provide between 1 and 12 processes.");
  }
  const seen = new Set();
  return jobs.map((job, index) => {
    const pid = String(job?.pid ?? `P${index + 1}`);
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(pid) || seen.has(pid)) {
      throw new TypeError("Process IDs must be unique and use 1–16 letters, numbers, _ or -.");
    }
    seen.add(pid);
    const arrivalTime = Number(job.arrivalTime ?? 0);
    const burstTime = Number(job.burstTime);
    const priority = Number(job.priority ?? 0);
    const workUnits = Number(job.workUnits ?? 100_000);
    if (!Number.isInteger(arrivalTime) || arrivalTime < 0 || arrivalTime > 10_000 ||
        !Number.isInteger(burstTime) || burstTime < 1 || burstTime > 10_000 ||
        !Number.isInteger(priority) || priority < 0 || priority > 10_000 ||
        !Number.isInteger(workUnits) || workUnits < 1 || workUnits > 1_000_000) {
      throw new TypeError(`Invalid timing, priority, or CPU work for process ${pid}.`);
    }
    return { pid, arrivalTime, burstTime, priority, workUnits, order: index };
  });
}

function metricsFor(jobs, segments) {
  const completion = new Map();
  const firstStart = new Map();
  for (const segment of segments) {
    if (segment.pid === "IDLE") continue;
    if (!firstStart.has(segment.pid)) firstStart.set(segment.pid, segment.start);
    completion.set(segment.pid, segment.end);
  }
  const processes = jobs.map((job) => {
    const completedAt = completion.get(job.pid);
    const turnaroundTime = completedAt - job.arrivalTime;
    return {
      pid: job.pid,
      arrivalTime: job.arrivalTime,
      burstTime: job.burstTime,
      priority: job.priority,
      firstStart: firstStart.get(job.pid),
      completionTime: completedAt,
      turnaroundTime,
      waitingTime: turnaroundTime - job.burstTime,
      responseTime: firstStart.get(job.pid) - job.arrivalTime,
    };
  });
  const end = segments.at(-1)?.end ?? 0;
  const busy = jobs.reduce((total, job) => total + job.burstTime, 0);
  return {
    processes,
    averageWaitingTime: Number((processes.reduce((s, p) => s + p.waitingTime, 0) / jobs.length).toFixed(2)),
    averageTurnaroundTime: Number((processes.reduce((s, p) => s + p.turnaroundTime, 0) / jobs.length).toFixed(2)),
    averageResponseTime: Number((processes.reduce((s, p) => s + p.responseTime, 0) / jobs.length).toFixed(2)),
    makespan: end,
    cpuUtilization: end ? Number(((busy / end) * 100).toFixed(2)) : 0,
  };
}

function nonPreemptive(jobs, algorithm) {
  const remaining = new Set(jobs.map((job) => job.pid));
  const segments = [];
  let time = 0;
  while (remaining.size) {
    const ready = jobs.filter((job) => remaining.has(job.pid) && job.arrivalTime <= time);
    if (!ready.length) {
      const nextArrival = Math.min(...jobs.filter((job) => remaining.has(job.pid)).map((job) => job.arrivalTime));
      segments.push({ pid: "IDLE", start: time, end: nextArrival });
      time = nextArrival;
      continue;
    }
    ready.sort((a, b) => {
      if (algorithm === "SJF") return a.burstTime - b.burstTime || a.arrivalTime - b.arrivalTime || a.order - b.order;
      if (algorithm === "PRIORITY") return a.priority - b.priority || a.arrivalTime - b.arrivalTime || a.order - b.order;
      return a.arrivalTime - b.arrivalTime || a.order - b.order;
    });
    const job = ready[0];
    segments.push({ pid: job.pid, start: time, end: time + job.burstTime });
    time += job.burstTime;
    remaining.delete(job.pid);
  }
  return segments;
}

function roundRobin(jobs, quantum) {
  if (!Number.isInteger(quantum) || quantum < 1 || quantum > 1_000) {
    throw new TypeError("Round-robin quantum must be between 1 and 1000.");
  }
  const ordered = [...jobs].sort((a, b) => a.arrivalTime - b.arrivalTime || a.order - b.order);
  const remaining = new Map(jobs.map((job) => [job.pid, job.burstTime]));
  const ready = [];
  const segments = [];
  let cursor = 0;
  let time = 0;
  while (cursor < ordered.length || ready.length) {
    if (!ready.length && cursor < ordered.length && time < ordered[cursor].arrivalTime) {
      segments.push({ pid: "IDLE", start: time, end: ordered[cursor].arrivalTime });
      time = ordered[cursor].arrivalTime;
    }
    while (cursor < ordered.length && ordered[cursor].arrivalTime <= time) ready.push(ordered[cursor++]);
    const job = ready.shift();
    if (!job) continue;
    const runFor = Math.min(quantum, remaining.get(job.pid));
    segments.push({ pid: job.pid, start: time, end: time + runFor });
    time += runFor;
    remaining.set(job.pid, remaining.get(job.pid) - runFor);
    while (cursor < ordered.length && ordered[cursor].arrivalTime <= time) ready.push(ordered[cursor++]);
    if (remaining.get(job.pid) > 0) ready.push(job);
  }
  return segments;
}

export function scheduleProcesses({ algorithm = "FCFS", jobs: inputJobs, quantum = 2 }) {
  const normalizedAlgorithm = String(algorithm).toUpperCase();
  if (!ALGORITHMS.has(normalizedAlgorithm)) {
    throw new TypeError(`Unsupported scheduling algorithm. Choose ${[...ALGORITHMS].join(", ")}.`);
  }
  const jobs = validateJobs(inputJobs);
  const segments = normalizedAlgorithm === "ROUND_ROBIN"
    ? roundRobin(jobs, Number(quantum))
    : nonPreemptive(jobs, normalizedAlgorithm);
  return { algorithm: normalizedAlgorithm, quantum: normalizedAlgorithm === "ROUND_ROBIN" ? Number(quantum) : null, segments, ...metricsFor(jobs, segments) };
}

export const schedulingAlgorithms = [...ALGORITHMS];

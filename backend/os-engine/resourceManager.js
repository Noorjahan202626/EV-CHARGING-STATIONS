function nonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

function validateModel(model) {
  const names = model?.resourceNames;
  const available = model?.available;
  const allocation = model?.allocation;
  const maximum = model?.maximum;
  const requests = model?.requests ?? allocation?.map(() => names?.map(() => 0));
  if (!Array.isArray(names) || names.length < 1 || names.length > 8 ||
      names.some((name) => typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,23}$/.test(name)) ||
      new Set(names).size !== names.length) throw new TypeError("Resource names must be unique identifiers (1–8 resources).");
  if (!Array.isArray(available) || available.length !== names.length || !available.every(nonNegativeInteger)) {
    throw new TypeError("Available resource counts must be non-negative integers matching resourceNames.");
  }
  if (!Array.isArray(allocation) || allocation.length < 1 || allocation.length > 12 ||
      !Array.isArray(maximum) || maximum.length !== allocation.length ||
      !Array.isArray(requests) || requests.length !== allocation.length) {
    throw new TypeError("Allocation, maximum, and requests need matching process rows (1–12 processes).");
  }
  const widthOk = (row) => Array.isArray(row) && row.length === names.length && row.every(nonNegativeInteger);
  if ([...allocation, ...maximum, ...requests].some((row) => !widthOk(row))) {
    throw new TypeError("Each resource matrix row must contain non-negative integers for every resource.");
  }
  const total = available.map((count, resourceIndex) => count + allocation.reduce((sum, row) => sum + row[resourceIndex], 0));
  for (let p = 0; p < allocation.length; p += 1) {
    for (let r = 0; r < names.length; r += 1) {
      if (maximum[p][r] < allocation[p][r] || maximum[p][r] > total[r]) {
        throw new TypeError(`Invalid maximum/allocation claim for process P${p + 1}, resource ${names[r]}.`);
      }
    }
  }
  return { names, available: [...available], allocation: allocation.map((row) => [...row]), maximum: maximum.map((row) => [...row]), requests: requests.map((row) => [...row]), total };
}

function atMost(left, right) { return left.every((value, index) => value <= right[index]); }
function add(left, right) { return left.map((value, index) => value + right[index]); }

/** Banker's safety check for deadlock avoidance. */
export function analyzeResourceSafety(model) {
  const state = validateModel(model);
  const work = [...state.available];
  const finish = state.allocation.map(() => false);
  const safeSequence = [];
  let progress = true;
  while (progress) {
    progress = false;
    for (let p = 0; p < finish.length; p += 1) {
      const need = state.maximum[p].map((claim, r) => claim - state.allocation[p][r]);
      if (!finish[p] && atMost(need, work)) {
        work.splice(0, work.length, ...add(work, state.allocation[p]));
        finish[p] = true;
        safeSequence.push(`P${p + 1}`);
        progress = true;
      }
    }
  }
  const unfinished = finish.map((done, index) => done ? null : `P${index + 1}`).filter(Boolean);
  const deadlockedProcesses = detectDeadlockedProcesses(state);
  const victimIndex = deadlockedProcesses.length
    ? state.allocation
      .map((row, index) => ({ index, held: row.reduce((sum, count) => sum + count, 0) }))
      .filter(({ index }) => deadlockedProcesses.includes(`P${index + 1}`))
      .sort((a, b) => a.held - b.held || b.index - a.index)[0].index
    : null;
  let recoveryRecommendation = null;
  if (victimIndex !== null) {
    const availableAfterRecovery = add(state.available, state.allocation[victimIndex]);
    const remainingState = {
      ...state,
      available: availableAfterRecovery,
      allocation: state.allocation.filter((_, index) => index !== victimIndex),
      maximum: state.maximum.filter((_, index) => index !== victimIndex),
      requests: state.requests.filter((_, index) => index !== victimIndex),
    };
    const remainingDeadlockedProcesses = detectDeadlockedProcesses(remainingState)
      .map((pid) => `P${Number(pid.slice(1)) - 1 >= victimIndex ? Number(pid.slice(1)) + 1 : Number(pid.slice(1))}`);
    recoveryRecommendation = {
      strategy: "Simulated recovery: abort one deadlocked process and release its allocated resources.",
      victimProcess: `P${victimIndex + 1}`,
      resourcesReleased: Object.fromEntries(state.names.map((name, resourceIndex) => [name, state.allocation[victimIndex][resourceIndex]])),
      availableAfterRecovery,
      remainingDeadlockedProcesses,
      deadlockCleared: remainingDeadlockedProcesses.length === 0,
    };
  }
  return {
    safe: unfinished.length === 0,
    safeSequence,
    unsafeProcesses: unfinished,
    deadlockedProcesses,
    recoveryRecommendation,
    resourceNames: state.names,
    total: state.total,
    available: state.available,
  };
}

/** Detection algorithm using current outstanding requests and allocations. */
function detectDeadlockedProcesses(state) {
  const work = [...state.available];
  const finish = state.allocation.map((row) => row.every((count) => count === 0));
  let progress = true;
  while (progress) {
    progress = false;
    for (let p = 0; p < finish.length; p += 1) {
      if (!finish[p] && atMost(state.requests[p], work)) {
        work.splice(0, work.length, ...add(work, state.allocation[p]));
        finish[p] = true;
        progress = true;
      }
    }
  }
  return finish.map((done, index) => done ? null : `P${index + 1}`).filter(Boolean);
}

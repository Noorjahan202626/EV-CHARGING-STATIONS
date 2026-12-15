import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";

const initialJobs = [
  { pid: "P1", arrivalTime: 0, burstTime: 6, priority: 2, workUnits: 180000 },
  { pid: "P2", arrivalTime: 1, burstTime: 4, priority: 1, workUnits: 140000 },
  { pid: "P3", arrivalTime: 2, burstTime: 3, priority: 3, workUnits: 100000 },
];

function resourceModel(mode) {
  if (mode === "deadlock") {
    return {
      resourceNames: ["chargerBay", "workerSlot"],
      available: [0, 0],
      allocation: [[1, 0], [0, 1], [0, 0]],
      maximum: [[1, 1], [1, 1], [1, 1]],
      requests: [[0, 1], [1, 0], [0, 0]],
    };
  }
  return {
    resourceNames: ["chargerBay", "workerSlot"],
    available: [1, 1],
    allocation: [[0, 0], [1, 0], [0, 1]],
    maximum: [[1, 1], [1, 1], [1, 1]],
    requests: [[1, 0], [0, 1], [0, 0]],
  };
}

export default function OsEngine() {
  const navigate = useNavigate();
  const token = localStorage.getItem("token");
  const role = (() => {
    try { return String(JSON.parse(localStorage.getItem("user") || "{}").role || "").toUpperCase(); }
    catch { return ""; }
  })();
  const [engine, setEngine] = useState(null);
  const [algorithm, setAlgorithm] = useState("FCFS");
  const [quantum, setQuantum] = useState(2);
  const [jobs, setJobs] = useState(initialJobs);
  const [resourceMode, setResourceMode] = useState("safe");
  const [result, setResult] = useState(null);
  const [queuePreview, setQueuePreview] = useState(null);
  const [stationId, setStationId] = useState("");
  const [queueBusy, setQueueBusy] = useState(false);
  const [queueError, setQueueError] = useState("");
  const [simulationError, setSimulationError] = useState("");
  const [statusError, setStatusError] = useState("");
  const [statusLoading, setStatusLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const loadStatus = useCallback(async () => {
    if (!token || !["OPERATOR", "ADMIN"].includes(role)) {
      navigate(token ? "/access-denied" : "/login", { replace: true });
      return;
    }
    try {
      const response = await fetch("/api/os-engine/status", { headers });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "OS engine status is unavailable.");
      setEngine(data.engine);
    } catch (err) {
      setStatusError(err.message);
    } finally { setStatusLoading(false); }
  }, [headers, navigate, role, token]);

  useEffect(() => {
    if (!token || !["OPERATOR", "ADMIN"].includes(role)) {
      navigate(token ? "/access-denied" : "/login", { replace: true });
      return undefined;
    }
    let active = true;
    fetch("/api/os-engine/status", { headers })
      .then((response) => response.json().catch(() => ({})).then((data) => {
        if (!response.ok) throw new Error(data.error || "OS engine status is unavailable.");
        return data;
      }))
      .then((data) => { if (active) setEngine(data.engine); })
      .catch((error) => { if (active) setStatusError(error.message); })
      .finally(() => { if (active) setStatusLoading(false); });
    return () => { active = false; };
  }, [headers, navigate, role, token]);

  function refreshStatus() {
    setStatusLoading(true);
    setStatusError("");
    loadStatus();
  }

  function updateJob(index, key, value) {
    setJobs((current) => current.map((job, jobIndex) => jobIndex === index
      ? { ...job, [key]: key === "pid" ? value : Number(value) }
      : job));
  }

  async function runSimulation(event) {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    setBusy(true);
    setSimulationError("");
    setResult(null);
    try {
      const response = await fetch("/api/os-engine/simulate", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ algorithm, quantum: Number(quantum), jobs, resourceModel: resourceModel(resourceMode) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "The simulation could not be completed.");
      setResult(data.result);
      await loadStatus();
    } catch (err) {
      setSimulationError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function previewQueue() {
    setQueueBusy(true);
    setQueueError("");
    setQueuePreview(null);
    try {
      const query = stationId.trim() ? `?stationId=${encodeURIComponent(stationId.trim())}` : "";
      const response = await fetch(`/api/os-engine/queue-preview${query}`, { headers });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not analyze the station queue.");
      setQueuePreview(data);
    } catch (err) {
      setQueueError(err.message);
    } finally {
      setQueueBusy(false);
    }
  }

  return (
    <DashboardLayout>
      <div className="container-fluid py-4 px-3 px-lg-4">
        <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-4">
          <div>
            <div className="text-uppercase small fw-bold text-success mb-1">Concurrency & resource management</div>
            <h1 className="h2 mb-2">OS Engine Lab</h1>
            <p className="text-secondary mb-0">Explore CPU scheduling, worker threads, synchronization, and deadlock safety with EV charging workloads.</p>
          </div>
          <div className="d-flex align-items-center gap-2">
            <span className={`badge rounded-pill ${statusError ? "text-bg-danger" : engine?.ready ? "text-bg-success" : "text-bg-secondary"}`}>
              {statusLoading ? "LOADING STATUS" : statusError ? "STATUS UNAVAILABLE" : engine?.ready ? "ENGINE READY" : "CONNECTING"}
            </span>
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={refreshStatus} disabled={statusLoading}>
              {statusLoading ? "Refreshing…" : "Refresh status"}
            </button>
          </div>
        </div>

        {statusError && <div className="alert alert-danger" role="alert">{statusError}</div>}
        {queueError && <div className="alert alert-danger" role="alert">Queue preview: {queueError}</div>}
        {simulationError && <div className="alert alert-danger" role="alert">Simulation: {simulationError}</div>}
        <div className="alert alert-info py-2 small" role="note">OS Engine counters are held in backend memory and reset whenever the backend restarts. PostgreSQL remains authoritative for persisted reservations and queue state.</div>

        <div className="row g-3 mb-4">
          <div className="col-12 col-md-6 col-xl-3"><Metric label="Worker threads" value={engine?.workers?.configuredWorkers ?? "—"} detail={`${engine?.workers?.busyWorkers ?? 0} active · ${engine?.workers?.queuedJobs ?? 0} queued`} /></div>
          <div className="col-12 col-md-6 col-xl-3"><Metric label="Completed CPU jobs" value={engine?.jobsCompleted ?? 0} detail={`${engine?.workers?.failedJobs ?? 0} worker failures`} /></div>
          <div className="col-12 col-md-6 col-xl-3"><Metric label="Semaphore" value={engine?.semaphore ? `${engine.semaphore.available}/${engine.semaphore.capacity}` : "—"} detail={`${engine?.semaphore?.waiting ?? 0} waiting for a worker slot`} /></div>
          <div className="col-12 col-md-6 col-xl-3"><Metric label="Station queue semaphores" value={`${engine?.stationQueueSemaphores?.capacityPerStation ?? 1} permit / station`} detail={`${engine?.stationQueueSemaphores?.activeStations ?? 0} station(s) currently queued`} /></div>
          <div className="col-12 col-md-6 col-xl-3"><Metric label="Booking lock timeout" value={engine?.lockTimeoutMs ? `${engine.lockTimeoutMs} ms` : "—"} detail={`${engine?.keyedChargerLocks?.activeKeys ?? 0} charger lock(s) active`} /></div>
          <div className="col-12 col-md-6 col-xl-3"><Metric label="Synchronization" value="Mutex + semaphores" detail={`${engine?.mutex?.waiting ?? 0} queued critical-section updates`} /></div>
        </div>

        <section className="card border-0 shadow-sm mb-4">
          <div className="card-body p-3 p-lg-4">
            <div className="d-flex flex-wrap justify-content-between align-items-start gap-3">
              <div><h2 className="h5 mb-1">Live EV queue preview</h2><p className="text-secondary small mb-0">Applies the OS priority scheduler to up to 12 waiting vehicles: fault-displaced first, then earliest join, then 2W before 3W before 4W. This preview is read-only.</p></div>
              <div className="d-flex gap-2 align-items-end">
                {role === "ADMIN" && <div><label className="form-label small mb-1" htmlFor="preview-station">Station ID</label><input id="preview-station" className="form-control form-control-sm" type="number" min="1" value={stationId} onChange={(event) => setStationId(event.target.value)} placeholder="Required for admin" /> </div>}
                <button type="button" className="btn btn-outline-success" onClick={previewQueue} disabled={queueBusy || (role === "ADMIN" && (!Number.isInteger(Number(stationId)) || Number(stationId) < 1))}>{queueBusy ? "Analyzing…" : "Preview queue order"}</button>
              </div>
            </div>
            {queuePreview && <div className="mt-3">
              <div className="small text-secondary mb-2">Station {queuePreview.stationId} · {queuePreview.totalWaiting} waiting · showing {queuePreview.previewed} · {queuePreview.schedulingPolicy}</div>
              {queuePreview.entries.length ? <div className="table-responsive"><table className="table table-sm align-middle mb-2"><thead><tr><th>Dispatch</th><th>Queue ID</th><th>Vehicle</th><th>Category</th><th>Displaced</th><th>Waiting (min)</th></tr></thead><tbody>{queuePreview.entries.map((entry) => <tr key={entry.queue_id}><th>{entry.dispatchPosition}</th><td>{entry.queue_id}</td><td>{entry.registration_no}</td><td>{entry.vehicle_category}</td><td>{entry.reservation_id ? "Yes" : "No"}</td><td>{entry.wait_minutes}</td></tr>)}</tbody></table></div> : <div className="alert alert-light border mb-2">No users are waiting at this station.</div>}
              <div className="small text-secondary">{queuePreview.note}</div>
            </div>}
          </div>
        </section>

        <div className="row g-4">
          <div className="col-12 col-xl-7">
            <section className="card border-0 shadow-sm h-100">
              <div className="card-body p-3 p-lg-4">
                <h2 className="h5 mb-1">CPU scheduler</h2>
                <p className="text-secondary small mb-4">Each process represents an EV operations task. The schedule models CPU time; bounded work is then dispatched to real Node worker threads.</p>
                <form onSubmit={runSimulation}>
                  <fieldset disabled={busy || !engine?.ready} className="border-0 p-0 m-0">
                  <div className="row g-3 mb-3">
                    <div className="col-sm-7">
                      <label htmlFor="os-algorithm" className="form-label">Scheduling algorithm</label>
                      <select id="os-algorithm" className="form-select" value={algorithm} onChange={(event) => setAlgorithm(event.target.value)}>
                        <option value="FCFS">First Come, First Served</option>
                        <option value="SJF">Shortest Job First</option>
                        <option value="PRIORITY">Priority (lower number first)</option>
                        <option value="ROUND_ROBIN">Round Robin</option>
                      </select>
                    </div>
                    {algorithm === "ROUND_ROBIN" && <div className="col-sm-5"><label htmlFor="os-quantum" className="form-label">Time quantum</label><input id="os-quantum" className="form-control" type="number" min="1" max="1000" step="1" required value={quantum} onChange={(event) => setQuantum(event.target.value)} /></div>}
                  </div>
                  <div className="table-responsive mb-3">
                    <table className="table table-sm align-middle">
                      <thead><tr><th>Process</th><th>Arrival</th><th>Burst</th><th>Priority</th><th>Worker load</th></tr></thead>
                      <tbody>{jobs.map((job, index) => <tr key={job.pid}>
                        <th scope="row">{job.pid}</th>
                        <td><NumberInput label={`${job.pid} arrival time`} value={job.arrivalTime} onChange={(value) => updateJob(index, "arrivalTime", value)} max={10000} /></td>
                        <td><NumberInput label={`${job.pid} burst time`} value={job.burstTime} onChange={(value) => updateJob(index, "burstTime", value)} min={1} max={10000} /></td>
                        <td><NumberInput label={`${job.pid} priority`} value={job.priority} onChange={(value) => updateJob(index, "priority", value)} max={10000} /></td>
                        <td><NumberInput label={`${job.pid} worker load`} value={job.workUnits} onChange={(value) => updateJob(index, "workUnits", value)} min={1} max={1000000} /></td>
                      </tr>)}</tbody>
                    </table>
                  </div>
                  <div className="row g-3 align-items-end">
                    <div className="col-sm-7"><label htmlFor="resource-mode" className="form-label">Resource state example</label><select id="resource-mode" className="form-select" value={resourceMode} onChange={(event) => setResourceMode(event.target.value)}><option value="safe">Safe allocation (Banker’s algorithm)</option><option value="deadlock">Deadlock detection case</option></select></div>
                    <div className="col-sm-5 d-grid"><button className="btn btn-success" type="submit" disabled={busy || !engine?.ready}>{busy ? "Running worker jobs…" : "Run OS simulation"}</button></div>
                  </div>
                  </fieldset>
                </form>
              </div>
            </section>
          </div>

          <div className="col-12 col-xl-5">
            <section className="card border-0 shadow-sm h-100">
              <div className="card-body p-3 p-lg-4">
                <h2 className="h5 mb-3">OS mechanisms</h2>
                <Mechanism title="Worker threads" text="CPU workload runs outside the Express event loop on actual Node worker_threads." />
                <Mechanism title="Mutex" text="A FIFO mutex protects shared engine counters from interleaved async updates." />
                <Mechanism title="Counting semaphore" text="Limits simultaneous work to the configured worker capacity and queues excess tasks." />
                <Mechanism title="Deadlock control" text="Banker’s safety analysis gives a safe sequence; a separate detector identifies processes stuck on outstanding resource requests." />
                <div className="alert alert-warning small mt-3 mb-0">This is an educational, single-host OS simulation. PostgreSQL row locks remain responsible for actual multi-request and multi-server reservation safety.</div>
              </div>
            </section>
          </div>
        </div>

        {result && <section className="card border-0 shadow-sm mt-4">
          <div className="card-body p-3 p-lg-4">
            <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3"><div><h2 className="h5 mb-1">Simulation result</h2><span className="text-secondary small">{result.algorithm}{result.quantum ? ` · quantum ${result.quantum}` : ""}</span></div>{result.resourceAnalysis && <span className={`badge ${result.resourceAnalysis.safe ? "text-bg-success" : "text-bg-danger"}`}>{result.resourceAnalysis.deadlockedProcesses.length ? "DEADLOCK DETECTED" : result.resourceAnalysis.safe ? "SAFE STATE" : "UNSAFE STATE"}</span>}</div>
            <div className="d-flex flex-wrap gap-2 mb-4">{result.segments.map((segment, index) => <div key={`${segment.pid}-${index}`} className={`border rounded px-3 py-2 ${segment.pid === "IDLE" ? "bg-light text-secondary" : "bg-success-subtle"}`}><strong>{segment.pid}</strong><div className="small">{segment.start}–{segment.end}</div></div>)}</div>
            <div className="row g-3 mb-4">
              <div className="col-6 col-md-3"><Metric label="Avg waiting" value={result.averageWaitingTime} detail="time units" /></div>
              <div className="col-6 col-md-3"><Metric label="Avg turnaround" value={result.averageTurnaroundTime} detail="time units" /></div>
              <div className="col-6 col-md-3"><Metric label="Avg response" value={result.averageResponseTime} detail="time units" /></div>
              <div className="col-6 col-md-3"><Metric label="CPU utilization" value={`${result.cpuUtilization}%`} detail={`${result.makespan} time units`} /></div>
            </div>
            <div className="table-responsive"><table className="table table-sm table-striped align-middle"><thead><tr><th>Process</th><th>First run</th><th>Completion</th><th>Wait</th><th>Turnaround</th><th>Worker checksum</th></tr></thead><tbody>{result.processes.map((process) => { const worker = result.workerResults.find((item) => item.pid === process.pid); return <tr key={process.pid}><th>{process.pid}</th><td>{process.firstStart}</td><td>{process.completionTime}</td><td>{process.waitingTime}</td><td>{process.turnaroundTime}</td><td><code>{worker?.checksum ?? "—"}</code></td></tr>; })}</tbody></table></div>
            <ResourceSummary analysis={result.resourceAnalysis} />
          </div>
        </section>}
      </div>
    </DashboardLayout>
  );
}

function NumberInput({ label, value, onChange, min = 0, max }) {
  return <input aria-label={label} className="form-control form-control-sm" type="number" min={min} max={max} step="1" required value={value} onChange={(event) => onChange(event.target.value)} />;
}

function Metric({ label, value, detail }) {
  return <div className="card border-0 bg-body-tertiary h-100"><div className="card-body py-3"><div className="small text-secondary">{label}</div><div className="fs-5 fw-semibold">{value}</div><div className="small text-secondary">{detail}</div></div></div>;
}

function Mechanism({ title, text }) {
  return <div className="d-flex gap-3 py-3 border-bottom"><span className="badge text-bg-success align-self-start">OS</span><div><h3 className="h6 mb-1">{title}</h3><p className="small text-secondary mb-0">{text}</p></div></div>;
}

function ResourceSummary({ analysis }) {
  if (!analysis) return null;
  const stateLabel = analysis.deadlockedProcesses.length
    ? "DEADLOCK DETECTED"
    : analysis.safe ? "SAFE STATE" : "UNSAFE STATE";
  return <div className={`alert ${analysis.safe ? "alert-success" : "alert-danger"} mb-0`}>
    <strong>{analysis.safe ? "Safe sequence:" : "No safe sequence."}</strong>{" "}
    {analysis.safe ? analysis.safeSequence.join(" → ") : `Unsafe processes: ${analysis.unsafeProcesses.join(", ") || "none"}.`}
    <div className="small mt-1">Deadlock detector: {analysis.deadlockedProcesses.length ? `blocked processes ${analysis.deadlockedProcesses.join(", ")}` : "no current deadlock detected"}. Resources: {analysis.resourceNames.map((name, index) => `${name} ${analysis.available[index]}/${analysis.total[index]} available`).join(" · ")}</div>
    <div className="small mt-1">Resource state: {stateLabel}.</div>
    {analysis.recoveryRecommendation && <div className="small mt-1">{analysis.recoveryRecommendation.strategy} Victim: {analysis.recoveryRecommendation.victimProcess}; releases {Object.entries(analysis.recoveryRecommendation.resourcesReleased).map(([name, count]) => `${count} ${name}`).join(", ")}. Simulated recovery {analysis.recoveryRecommendation.deadlockCleared ? "clears the deadlock" : `leaves ${analysis.recoveryRecommendation.remainingDeadlockedProcesses.join(", ")} blocked`}.</div>}
  </div>;
}

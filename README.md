# EV Charging Station Orchestrator — Final Integrated

This project combines the feature-rich `Updated_MP` application with the OS Engine Lab. The supplied database and application files are retained as project artifacts; text inside them is reference material, not execution instructions.

## Integrated OS Engine

- FCFS, SJF, priority and round-robin CPU scheduling with Gantt segments and response, waiting, turnaround and utilization metrics.
- A bounded Node `worker_threads` pool for CPU workloads, coordinated through a FIFO mutex and counting semaphore.
- Real reservation booking acquires a keyed OS mutex per charger, then sets PostgreSQL's transaction-local `lock_timeout`. Lock timeouts/overlaps map to HTTP 409; PostgreSQL deadlocks map to retryable HTTP 503. Successful acquisition returns `lockStatus: "GRANTED"`.
- Queue join/accept/decline, reservation cancellation, check-in, session stop and operator charger recovery use a one-permit semaphore per station before opening their DB transaction. PostgreSQL station/charger/reservation row locks protect concurrent server processes.
- Queue dispatch creates a five-minute confirmed reservation hold on a compatible free charger. Accepting converts that hold into a served queue entry; decline/expiry releases the hold and dispatches the next eligible entry. Joining at a station with a compatible free charger triggers immediate dispatch.
- Reservations displaced by a charger fault retain their reservation ID with `QUEUED` status. Late arrivals past the 15-minute check-in grace period are placed at the back of the ordinary queue; fault-displaced entries retain priority. Active sessions are moved to a compatible available charger or stopped with their delivered energy saved before entering the priority queue. Restoring a charger to `AVAILABLE` dispatches the next compatible queue entry.
- Banker's safety analysis, deadlock detection, and simulated victim selection/resource release.
- Operator-only OS Engine Lab at `/os-engine` with API routes at `/api/os-engine/status` and `/api/os-engine/simulate`.
- A read-only live queue preview at `/api/os-engine/queue-preview`. It mirrors live queue order: fault-displaced entries first, then earliest join, then 2W, 3W and 4W. It does not reserve chargers or change queue records.
- Dijkstra road routing at `/api/routing/dijkstra`: the backend uses OSRM to seed a route corridor, fetches nearby drivable OpenStreetMap ways, runs Dijkstra by road distance, and returns a polyline and estimated drive time. Booking shows the route after station selection and again after confirmation, including after returning from mock payment. The result is shortest in the fetched corridor graph, not a guarantee of the globally shortest route. It needs network access to public OSRM and Overpass services; if they fail, the UI reports the route issue and lets the user continue booking without guidance.
- Demo reservation journey: after confirmation, the booking screen tracks browser location and requests a fresh Dijkstra route when the reported position is over 150 m from the current route. At the station, scan the reservation's QR (or paste its manual JSON demo code); the authenticated backend verifies ownership, station and charger identity, and the existing check-in window before starting the charging session.
- Demo charging is accelerated (one simulated minute per real second), starting at an estimated 20% on a 48 kWh demo battery. Battery percentage, power and delivered energy are explicitly estimated/simulated and do not come from vehicle or charger hardware. Stop manually, at slot end, or at the estimated 100% battery threshold; the existing charging-session record and station tariff produce a final receipt.

The OS keyed mutex/semaphores coordinate requests inside one Node process. Booking attempts for a charger share a keyed mutex; queue mutations and station operations share a one-per-station semaphore. Each operation also uses a transaction-local PostgreSQL lock timeout and row locks within its PostgreSQL transaction. PostgreSQL transactions and row locks remain authoritative across concurrent requests and multiple backend instances; process-local locks only reduce local contention. The worker semaphore is separately sized to the worker pool. OS Engine counters are in memory and reset when the backend restarts.

## Configure and run

1. Make a local copy of `backend/.env.example` named `backend/.env` and fill in your local PostgreSQL password and a private JWT secret. Never share the completed `.env` file.
2. Install backend dependencies from `backend/` with `npm install`, then start it with `npm start` (or `npm run dev`).
3. Install frontend dependencies from `frontend/frontend/` with `npm install`, then start it with `npm run dev` and open the Vite URL it prints.
4. Sign in with an operator or admin account to access **OS Engine Lab**. An operator previews their assigned station queue; an admin enters a station ID.
5. For the demo journey, sign in as a user with a registered vehicle, book a future station slot, then allow location/camera access as desired. Camera QR support depends on browser `BarcodeDetector` support and a secure context; the manual demo-code field remains available when scanning cannot be used. The frontend's `qrcode` dependency renders the reservation code.

The distributable archive omits `node_modules`, local `.env` secrets, Git metadata and nested duplicate project copies. Do not run database initialization scripts against an existing populated database. `EV_Charging_Database/database/12_backend_runtime_columns.sql` adds runtime columns expected by the updated backend, and `13_reservation_queued_status.sql` allows the `QUEUED` reservation state. The demo flow uses existing reservation and charging-session columns, so it adds no migration. Inspect and back up the target database before applying any existing migration. No SQL migration is run automatically.

## OS Engine checks

- From `backend/`, run `npm test` for scheduler, resource manager, synchronization, worker-pool, API authorization/validation, and concurrency-response unit tests.
- The PostgreSQL overlap test is skipped unless `TEST_DATABASE_URL` is explicitly set to a database whose name contains a standalone `test` component (for example `ev_test`). It exercises the same charger-row-lock and overlap-check helper as the booking route, creating and dropping only a uniquely named schema there; it never reads `backend/.env` or the app's `DB_*` settings.
- From `backend/`, run `npm run check` for backend syntax checks.
- From `frontend/frontend/`, run `npm run lint` and `npm run build`.

## Verification status

The OS Engine unit/API suite passed. The PostgreSQL booking-overlap integration check was skipped because `TEST_DATABASE_URL` was not configured, so cross-connection booking behavior still needs verification against an explicitly provisioned test database. Backend syntax checks passed. Targeted lint for the OS Engine Lab page passed; full frontend lint reported 62 errors and 6 warnings in other application files. The frontend production build succeeded with a warning about the existing large JavaScript bundle. No database initialization scripts or migrations were run. External routing, full browser booking flows, and production multi-instance behavior were not verified here.

## Project layout

- `backend/os-engine/` — scheduling, worker pool, synchronization and resource/deadlock simulation.
- `backend/routes/osEngine.js` — authenticated OS API plus read-only EV queue preview.
- `frontend/frontend/src/pages/OsEngine.jsx` — operator OS Engine Lab.
- `EV_Charging_Database/database/` — schema and migrations, including the additive runtime compatibility migration.

## Verification status


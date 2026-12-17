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
- Road routing at `/api/routing/dijkstra`: the backend fetches a driving route from OSRM, then tries to build an OpenStreetMap road graph and find a Dijkstra path through it. If Overpass or the graph fails but OSRM returned road geometry, the app displays the OSRM road route. It uses a clearly labeled straight-line estimate only when neither road route is available. The Dijkstra result is shortest in the fetched corridor graph, not a guarantee of the globally shortest route. Routing needs backend network access to public OSRM and Overpass services.
- Role-based sign-in uses the authenticated account role: users land on the simplified driver dashboard, while operators and admins land in operator control. Operator APIs check the signed role and the assigned station. Admin access to the operator tools remains available.
- Driver flow: manage registration number, category, manufacturer, model and connector types in My Vehicles; Find Stations shows the map and nearest stations by straight-line distance; Check compatibility uses the saved vehicle to rank compatible stations first without hiding other stations. Select a station for the existing road route, then reserve an available time slot.
- Reservation payment is simulated only. After successful demo payment, the reservation owner receives a six-digit reservation-specific check-in code. The operator enters that code on the station booking list to activate the session. The backend validates station assignment, reservation, charger, successful payment, code and the slot-start through inclusive 15-minute grace window. Operators can record NO_SHOW only after that window expires; the user receives an in-app notification.
- Demo charging is accelerated (one simulated minute per real second), starting at an estimated 20% on a 48 kWh demo battery. Battery percentage, power and delivered energy are explicitly estimated/simulated and do not come from vehicle or charger hardware. Stop manually, at slot end, or at the estimated 100% battery threshold; the existing charging-session record and station tariff produce a final receipt.

The OS keyed mutex/semaphores coordinate requests inside one Node process. Booking attempts for a charger share a keyed mutex; queue mutations and station operations share a one-per-station semaphore. Each operation also uses a transaction-local PostgreSQL lock timeout and row locks within its PostgreSQL transaction. PostgreSQL transactions and row locks remain authoritative across concurrent requests and multiple backend instances; process-local locks only reduce local contention. The worker semaphore is separately sized to the worker pool. OS Engine counters are in memory and reset when the backend restarts.

## Booking and charging flow notes

- The booking screen presents a calendar-style day grid with date navigation and a 30-second availability refresh. Charging slots run hourly from 08:00 to 22:00 Asia/Kolkata; the UI displays IST and hides slots that have started while showing future occupied slots as disabled. The booking API revalidates the Kolkata operating window and current server time under the charger row lock before insertion.
- Availability is evaluated against PostgreSQL `clock_timestamp()`. A slot is bookable only while its end is in the future and its inclusive 15-minute check-in window has not expired. At exactly 15 minutes after slot start check-in is still valid; immediately after that, the reservation is a no-show and the slot is unavailable. The booking API repeats the same rule, so stale browser results cannot reserve an expired slot. Late arrivals keep the existing queue behavior.
- Selecting a station requests a road route from browser location. If location is denied or unavailable, the booking flow can continue without route guidance. Location tracking and rerouting continue when browser location and a route are available.
- A valid check-in opens the simulated demo charging panel. The model uses a 48 kWh demo battery starting at 20%, power from the selected charger's listed rating, and an accelerated clock where one real second represents one simulated minute: estimated kWh = kW × elapsed real seconds ÷ 60. Estimated battery percentage is 20% + energy ÷ 48 kWh × 100, capped at 100%. Battery percentage, power, and delivered energy are labeled simulated/estimated and are not read from vehicle or charger hardware. The user can stop the demo; the server scheduler also stops it at reservation end or the simulated full-battery threshold. Final energy is bounded by elapsed time and battery capacity, and receipt cost uses the session's saved station tariff.
- Completion creates one `SESSION_COMPLETED` user notification with the station, charger, reservation, session, stop reason, estimated energy, and cost. During an early user stop, the user may optionally ask to send the station operator a clearly labeled demo notification. Both use the existing notifications table and WebSocket notification event; row-lock serialization and an idempotent notification insert prevent duplicates when stop is repeated. The UI reports whether the optional owner notification was sent.
- A 30-minute cancellation cutoff is enforced in the API using PostgreSQL server time; cancellation is denied at or after slot start minus 30 minutes and is never allowed for an active reservation. Active sessions end on slot end, user stop, charger fault, or the simulated full-battery limit. Energy, power, battery percentage and cost are demo estimates; there is no hardware connection. Completion receipts and in-app notifications are generated idempotently.

## Configure and run

1. Make a local copy of `backend/.env.example` named `backend/.env` and fill in your local PostgreSQL password and a private JWT secret. Never share the completed `.env` file.
2. To enable operator OTP check-in, manually apply migration 14 to the database identified by the backend's `DB_HOST`, `DB_PORT`, and `DB_NAME` settings. It is not needed for Add Vehicle when the database already has `make` and `model`.
3. Install backend dependencies from `backend/` with `npm install`, then start it with `npm start` (or `npm run dev`).
4. Install frontend dependencies from `frontend/frontend/` with `npm install`, then start it with `npm run dev` and open the Vite URL it prints.
5. Sign in with an operator or admin account to access **OS Engine Lab**. An operator previews their assigned station queue; an admin enters a station ID.
6. For the demo journey, sign in as a user with a registered vehicle, book a future station slot, make the simulated payment, then show the reservation's six-digit check-in code to the station operator.

The distributable archive omits `node_modules`, local `.env` secrets, Git metadata and nested duplicate project copies. Do not run database initialization scripts against an existing populated database. `EV_Charging_Database/database/12_backend_runtime_columns.sql` adds runtime columns expected by the backend, `13_reservation_queued_status.sql` allows the `QUEUED` reservation state and adds the queue offer link, and `15_vehicle_default_flag.sql` adds the vehicle dashboard's default-vehicle flag. The operator OTP flow uses the idempotent `EV_Charging_Database/database/14_reservation_checkin_code.sql` migration to add a reservation check-in code. These migrations are applied manually; the application never runs migrations automatically.

### Vehicle manufacturer field mapping

The form/API payload calls the field `manufacturer`, but the database schema calls it `vehicles.make`. Backend queries map `make AS manufacturer` for responses and write to `make` for inserts/updates. This preserves the UI field without requiring a duplicate `manufacturer` database column. The existing dataset migration 06 defines `make` and `model`; do not rerun that data-import script to fix Add Vehicle.

For the reported `manufacturer` error, deploy/restart the backend with this mapping and retry **Add Vehicle**; no migration is required when `make` and `model` already exist. If the error still mentions `manufacturer`, the running backend is still using the old route code. If the error instead says `make` is missing, check the same database used by the backend with:

```sql
SELECT current_database(), current_user, current_schema();

SELECT table_schema, column_name
FROM information_schema.columns
WHERE table_name = 'vehicles'
  AND column_name IN ('make', 'model')
  AND table_schema = ANY (current_schemas(false))
ORDER BY column_name;
```

Both `make` and `model` should appear. Migration 14 is only needed separately for operator OTP check-in; if applying it, connect to the backend's configured database/user and run the file manually. Do not run database creation or initialization scripts for the vehicle field mapping.

## OS Engine checks

- From `backend/`, run `npm test` for scheduler, resource manager, synchronization, worker-pool, API authorization/validation, and concurrency-response unit tests.
- The PostgreSQL overlap test is skipped unless `TEST_DATABASE_URL` is explicitly set to a database whose name contains a standalone `test` component (for example `ev_test`). It exercises the same charger-row-lock and overlap-check helper as the booking route, creating and dropping only a uniquely named schema there; it never reads `backend/.env` or the app's `DB_*` settings.
- From `backend/`, run `npm run check` for backend syntax checks.
- From `frontend/frontend/`, run `npm run lint` and `npm run build`.

## Project layout

- `backend/os-engine/` — scheduling, worker pool, synchronization and resource/deadlock simulation.
- `backend/routes/osEngine.js` — authenticated OS API plus read-only EV queue preview.
- `frontend/frontend/src/pages/OsEngine.jsx` — operator OS Engine Lab.
- `EV_Charging_Database/database/` — schema and migrations, including the additive runtime compatibility migration.

## Latest implementation verification

Latest verification: backend `npm test` passed 26 tests and skipped the PostgreSQL overlap integration test because `TEST_DATABASE_URL` was not configured. Backend `npm run check` and syntax checks for the changed route files passed. Full frontend `npm run lint` reports 42 errors and 6 warnings across the existing application lint backlog. Frontend `npm run build` passed with the existing large-bundle warning. Migration 14 was added but not applied; no database was initialized.


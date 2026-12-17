import test from "node:test";
import assert from "node:assert/strict";
import { isCancellationAllowed, isCheckinCodeWindowOpen, isReservationCheckinCodeMatch } from "../utils/reservationTime.js";
import { rankStationsByCompatibilityAndDistance } from "../../frontend/frontend/src/utils/stationRanking.js";

const start = "2035-04-01T09:00:00.000Z";
const end = "2035-04-01T10:00:00.000Z";

test("reservation OTP window starts at slot start and includes the exact 15-minute boundary", () => {
  assert.equal(isCheckinCodeWindowOpen("2035-04-01T08:59:59.999Z", start, end), false);
  assert.equal(isCheckinCodeWindowOpen(start, start, end), true);
  assert.equal(isCheckinCodeWindowOpen("2035-04-01T09:15:00.000Z", start, end), true);
  assert.equal(isCheckinCodeWindowOpen("2035-04-01T09:15:00.001Z", start, end), false);
});

test("cancellation closes at slot start minus 30 minutes", () => {
  assert.equal(isCancellationAllowed("2035-04-01T08:29:59.999Z", start), true);
  assert.equal(isCancellationAllowed("2035-04-01T08:30:00.000Z", start), false);
});

test("check-in code is bound to the selected reservation and rejects another booking's code", () => {
  const reservationA = "104207";
  const reservationB = "883114";
  assert.equal(isReservationCheckinCodeMatch(reservationA, reservationA), true);
  assert.equal(isReservationCheckinCodeMatch(reservationA, reservationB), false);
  assert.equal(isReservationCheckinCodeMatch(null, reservationA), false);
});

test("compatibility ranking keeps all stations and sorts by compatibility then Haversine distance", () => {
  const stations = [
    { id: 1, distanceKm: 2, connectors: [{ id: 8, code: "CCS2" }] },
    { id: 2, distanceKm: 1, connectors: [{ id: 3, code: "TYPE2" }] },
    { id: 3, distanceKm: 5, connectors: [{ id: 3, code: "CCS2" }] },
  ];
  const ranked = rankStationsByCompatibilityAndDistance(stations, [3], ["TYPE2"], true);
  assert.deepEqual(ranked.map((station) => station.id), [2, 3, 1]);
  assert.equal(ranked.length, stations.length);
  assert.equal(ranked[2].vehicleCompatible, false);
});

test("nearest-first ordering remains the default when compatibility ranking is off", () => {
  const stations = [
    { id: "far", distanceKm: 4, connectors: [{ code: "CCS2" }] },
    { id: "near", distanceKm: 0.5, connectors: [{ code: "TYPE2" }] },
  ];
  assert.deepEqual(rankStationsByCompatibilityAndDistance(stations, [], [], false).map((s) => s.id), ["near", "far"]);
});

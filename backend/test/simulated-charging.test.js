import test from "node:test";
import assert from "node:assert/strict";
import { DEMO_FULL_BATTERY_ENERGY_KWH, finalizeSimulatedSession } from "../utils/simulatedCharging.js";

const startTime = "2035-04-01T09:00:00.000Z";
const slotEnd = "2035-04-01T10:00:00.000Z";

test("session finalization stops at slot end and prices the bounded energy", () => {
  const result = finalizeSimulatedSession({
    startTime, serverNow: "2035-04-01T10:05:00.000Z", slotEnd,
    powerKw: 20, requestedEnergyKwh: 10, tariff: 12.5,
  });
  assert.equal(result.endReason, "SLOT_END");
  assert.equal(result.endTime.toISOString(), slotEnd);
  assert.equal(result.energyKwh, 10);
  assert.equal(result.finalCost, 125);
});

test("session finalization caps simulated energy at the 100% battery threshold", () => {
  const result = finalizeSimulatedSession({
    startTime, serverNow: "2035-04-01T09:30:00.000Z", slotEnd,
    powerKw: 200, requestedEnergyKwh: 100, tariff: 10,
  });
  assert.equal(result.endReason, "BATTERY_FULL");
  assert.equal(result.energyKwh, DEMO_FULL_BATTERY_ENERGY_KWH);
  assert.equal(result.finalCost, DEMO_FULL_BATTERY_ENERGY_KWH * 10);
});

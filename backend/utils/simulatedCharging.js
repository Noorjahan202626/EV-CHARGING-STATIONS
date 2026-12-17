export const DEMO_BATTERY_CAPACITY_KWH = 48;
export const DEMO_START_BATTERY_PERCENT = 20;
export const DEMO_FULL_BATTERY_ENERGY_KWH = DEMO_BATTERY_CAPACITY_KWH * (100 - DEMO_START_BATTERY_PERCENT) / 100;

export function finalizeSimulatedSession({ startTime, serverNow, slotEnd, powerKw, storedEnergyKwh = 0, requestedEnergyKwh, tariff }) {
  const nowMs = new Date(serverNow).getTime();
  const slotEndMs = new Date(slotEnd).getTime();
  const effectiveStopMs = Math.min(nowMs, slotEndMs);
  const elapsedSeconds = Math.max(0, (effectiveStopMs - new Date(startTime).getTime()) / 1000);
  const power = Math.max(0, Number(powerKw) || 0);
  const maxByElapsed = power * elapsedSeconds / 60;
  const hasRequestedReading = requestedEnergyKwh !== undefined && requestedEnergyKwh !== null && Number.isFinite(Number(requestedEnergyKwh));
  const requestedEnergy = hasRequestedReading ? Math.max(0, Number(requestedEnergyKwh)) : power * Math.max(0.05, elapsedSeconds / 3600);
  const energyKwh = Math.round(Math.min(DEMO_FULL_BATTERY_ENERGY_KWH, Math.max(Number(storedEnergyKwh) || 0, Math.min(requestedEnergy, maxByElapsed))) * 1000) / 1000;
  const safeTariff = Math.max(0, Number(tariff) || 0);
  const finalCost = Math.round(energyKwh * safeTariff * 100) / 100;
  const endReason = nowMs >= slotEndMs
    ? "SLOT_END"
    : energyKwh >= DEMO_FULL_BATTERY_ENERGY_KWH
      ? "BATTERY_FULL"
      : "USER_STOP";

  return { energyKwh, finalCost, tariff: safeTariff, elapsedSeconds, endTime: new Date(effectiveStopMs), endReason };
}
